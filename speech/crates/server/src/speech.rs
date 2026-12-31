//! The engines as the server uses them: loaded when somebody connects, kept warm while anyone is there, unloaded when
//! idle; one utterance spoken at a time, finals before interims.
//!
//! **Cold starts.** An idle process's memory ends up in swap, and the first answer then waits seconds for the disk. So
//! an idle server holds no models at all (nothing to swap out; they load from the page cache in a second or two), a
//! connection loads them before anybody has spoken, and while someone is connected a tiny run every `WARM` keeps every
//! weight in use.
//!
//! **One voice's engine at a time.** Supertonic or Qwen, whichever spoke last or was asked for last (`prepare`): the other
//! is unloaded first, so that both never take memory together.

use crate::models::{Models, State};
use crate::natural::{self, Made, Natural, Qwen, Voices};
use crate::segmenter::{Segmenter, Settings};
use crate::text::sentences;
use anyhow::{bail, ensure, Context, Result};
use speech_engine::{Sentence, Stt, Tts, SAMPLE_RATE};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Mutex as FairMutex, OwnedMutexGuard, Semaphore};

pub const NOT_READY: &str = "the speech recognizer is not downloaded yet";
const NO_SUPERTONIC: &str = "Supertonic is not downloaded";
const GAP: f32 = 0.25; // seconds between sentences
pub const DEFAULT_SPEED: f32 = 1.05;
const WARM: Duration = Duration::from_secs(120);
/// The most audio decoded ahead of an utterance's end: longer ones are split by the detector.
const MAX_AHEAD: usize = 30 * crate::segmenter::RATE;

/// Who speaks: a voice of Supertonic's (one of `VOICES`), or one made for Qwen (its id).
#[derive(Clone, Debug, PartialEq)]
pub enum Voice {
    Quick(&'static str),
    Natural(Arc<str>),
}

impl Voice {
    pub fn engine(&self) -> &'static str {
        match self {
            Voice::Quick(_) => crate::api::ENGINE,
            Voice::Natural(_) => natural::ENGINE,
        }
    }

    /// Its id in the API.
    pub fn id(&self) -> String {
        match self {
            Voice::Quick(name) => format!("{}-{name}", crate::api::ENGINE),
            Voice::Natural(id) => id.to_string(),
        }
    }

    pub fn rate(&self) -> u32 {
        match self {
            Voice::Quick(_) => SAMPLE_RATE,
            Voice::Natural(_) => natural::SAMPLE_RATE,
        }
    }

    pub fn languages(&self) -> &'static [(&'static str, &'static str)] {
        match self {
            Voice::Quick(_) => speech_engine::LANGUAGES,
            Voice::Natural(_) => natural::LANGUAGES,
        }
    }
}

/// What to say, checked.
#[derive(Clone, Debug)]
pub struct Say {
    /// One after another; what comes of each is told apart (`say`'s chunks).
    pub texts: Vec<String>,
    pub voice: Voice,
    /// Supertonic's only: Qwen speaks as fast as its recording did.
    pub speed: Option<f32>,
    pub language: &'static str,
    /// How long what was said before it is still heard. Nothing: a silence it begins with is only a wait.
    pub heard: Duration,
}

/// The engine that speaks.
enum Speaker {
    Quick(Box<dyn Tts>),
    Natural(Box<dyn Natural>),
}

/// Loads `Natural` for the voices given.
type Load = dyn Fn(&Voices) -> Result<Box<dyn Natural>> + Send + Sync;

/// The Qwen's side: their model, downloaded only when somebody asks, and the voices made.
pub struct Naturals {
    pub models: Arc<Models>,
    pub voices: Voices,
    pub supported: bool,
    load: Box<Load>,
    /// As measured; read again from the disk after a download.
    speed: Mutex<Option<natural::Speed>>,
}

impl Naturals {
    pub fn new(models: Arc<Models>, voices: PathBuf) -> Self {
        let dir = models.dir.clone();
        Self::with(models, Voices::new(voices), natural::supported(), Box::new(move |voices| Ok(Box::new(Qwen::load(&dir, voices.clone())?))))
    }

    pub fn with(models: Arc<Models>, voices: Voices, supported: bool, load: Box<Load>) -> Self {
        let speed = Mutex::new(natural::Speed::read(&models.dir));
        Naturals { models, voices, supported, load, speed }
    }

    pub fn speed(&self) -> Option<natural::Speed> {
        *self.speed.lock().unwrap()
    }

    /// Has them used although this machine was measured as too slow; whether there was a measure.
    pub fn accept(&self) -> Result<bool> {
        let mut speed = self.speed.lock().unwrap();
        let Some(measured) = speed.as_mut().filter(|_| self.models.ready()) else { return Ok(false) };
        let accepted = natural::Speed { accepted: true, ..*measured };
        accepted.write(&self.models.dir)?;
        *measured = accepted;
        Ok(true)
    }

    /// Why nobody can speak with them now; `None`: they can.
    pub fn trouble(&self) -> Option<&'static str> {
        if !self.supported {
            Some("this processor is too slow for Qwen")
        } else if self.models.state() == State::Checking {
            Some("Qwen is being tried out")
        } else if !self.models.ready() {
            Some("Qwen is not downloaded yet")
        } else if !self.speed().is_some_and(|speed| speed.enough()) {
            Some("this machine is too slow for Qwen")
        } else {
            None
        }
    }

    pub fn report(&self) -> serde_json::Value {
        let mut report = self.models.report();
        if !self.supported {
            report["state"] = "unsupported".into();
        } else if self.models.ready() && self.trouble().is_some() {
            report["state"] = "slow".into();
        }
        report["speed"] = self.speed().map_or(serde_json::Value::Null, |speed| serde_json::json!({ "factor": speed.factor, "first": speed.first }));
        report
    }
}

struct Slot<T: ?Sized>(Mutex<Option<Arc<T>>>);

impl<T: ?Sized> Slot<T> {
    /// The loaded engine; loads it while others wait. Blocking.
    fn get(&self, load: impl FnOnce() -> Result<Box<T>>) -> Result<Arc<T>> {
        let mut slot = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if slot.is_none() {
            *slot = Some(load()?.into());
        }
        Ok(slot.clone().unwrap())
    }

    fn clear(&self) -> bool {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take().is_some()
    }
}

pub struct Speech {
    /// The recognizer's: without it there is no voice mode.
    pub models: Arc<Models>,
    pub supertonic: Arc<Models>,
    pub naturals: Arc<Naturals>,
    stt: Slot<dyn Stt>,
    /// One utterance at a time, in the order asked.
    speaker: Arc<FairMutex<Option<Speaker>>>,
    /// The last one asked for was `Natural`: the next connection loads it.
    natural: AtomicBool,
    /// Milliseconds to Qwen's last first sound.
    pub begins: AtomicU64,
    finals: Semaphore,
    interims: Semaphore,
    aheads: Semaphore,
    users: AtomicUsize,
    used: Mutex<Instant>,
    idle: Duration,
    vad: Settings,
}

/// Someone is connected: the models stay loaded while this lives.
pub struct User(Arc<Speech>);

impl Drop for User {
    fn drop(&mut self) {
        self.0.touch();
        self.0.users.fetch_sub(1, Ordering::SeqCst);
    }
}

fn setting(name: &str, default: f32) -> f32 {
    std::env::var(name).ok().and_then(|value| value.parse().ok()).unwrap_or(default)
}

impl Speech {
    pub fn new(models: Arc<Models>, supertonic: Arc<Models>, naturals: Naturals) -> Arc<Self> {
        let speech = Arc::new(Speech {
            models,
            supertonic,
            naturals: Arc::new(naturals),
            stt: Slot(Mutex::new(None)),
            speaker: Arc::default(),
            natural: AtomicBool::new(false),
            begins: AtomicU64::new(1000),
            finals: Semaphore::new(2),
            interims: Semaphore::new(1),
            aheads: Semaphore::new(1),
            users: AtomicUsize::new(0),
            used: Mutex::new(Instant::now()),
            idle: Duration::from_secs_f32(setting("VOICE_IDLE_S", 600.0).max(1.0)),
            vad: Settings {
                threshold: setting("VOICE_VAD_THRESHOLD", 0.5),
                silence: setting("VOICE_VAD_SILENCE", 0.8),
                min_speech: setting("VOICE_VAD_MIN_SPEECH", 0.15),
                preroll_ms: setting("VOICE_VAD_PREROLL_MS", 750.0),
                ..Default::default()
            },
        });
        let measured = Arc::downgrade(&speech);
        speech.naturals.models.check(Arc::new(move || measured.upgrade().map_or(Ok(()), |speech| speech.measure())));
        speech
    }

    fn touch(&self) {
        *self.used.lock().unwrap() = Instant::now();
    }

    /// The turn to speak; waits for it.
    async fn turn(&self) -> OwnedMutexGuard<Option<Speaker>> {
        self.speaker.clone().lock_owned().await
    }

    /// Supertonic, loaded into `turn`. Blocking.
    fn quick<'a>(&self, turn: &'a mut Option<Speaker>) -> Result<&'a dyn Tts> {
        ensure!(self.supertonic.ready(), NO_SUPERTONIC);
        self.touch();
        self.natural.store(false, Ordering::SeqCst);
        if !matches!(turn, Some(Speaker::Quick(_))) {
            unload(turn);
            *turn = Some(Speaker::Quick(timed("Supertonic", || speech_engine::load_tts(&self.supertonic.dir))?));
        }
        let Some(Speaker::Quick(tts)) = turn else { unreachable!() };
        Ok(&**tts)
    }

    /// Qwen, loaded into `turn`. Blocking.
    fn natural<'a>(&self, turn: &'a mut Option<Speaker>) -> Result<&'a mut dyn Natural> {
        if let Some(trouble) = self.naturals.trouble() {
            bail!("{trouble}");
        }
        self.touch();
        self.natural.store(true, Ordering::SeqCst);
        self.load_natural(turn)
    }

    fn load_natural<'a>(&self, turn: &'a mut Option<Speaker>) -> Result<&'a mut dyn Natural> {
        if !matches!(turn, Some(Speaker::Natural(_))) {
            unload(turn);
            *turn = Some(Speaker::Natural(timed("Qwen", || (self.naturals.load)(&self.naturals.voices))?));
        }
        let Some(Speaker::Natural(natural)) = turn else { unreachable!() };
        Ok(&mut **natural)
    }

    /// Has `voice` ready before it is asked to speak.
    pub fn prepare(self: &Arc<Self>, voice: Voice, language: &'static str) {
        let speech = self.clone();
        tokio::spawn(async move {
            let mut turn = speech.turn().await;
            let result = tokio::task::spawn_blocking(move || match &voice {
                Voice::Quick(_) => speech.quick(&mut turn).map(drop),
                Voice::Natural(id) => speech.natural(&mut turn)?.prepare(id, language),
            })
            .await;
            if let Ok(Err(error)) = result {
                eprintln!("speech: {error:#}");
            }
        });
    }

    /// Tries Qwen out after its download: how fast it speaks here. Blocking, on a thread of its own.
    fn measure(&self) -> Result<()> {
        let mut turn = self.speaker.clone().blocking_lock_owned();
        let natural = self.load_natural(&mut turn)?;
        let (samples, said) = natural::stand_in();
        let file = natural.learn(&samples, natural::SAMPLE_RATE, said)?;
        let speed = natural.measure(&file)?;
        eprintln!("speech: Qwen takes {:.2} s for a second of speech here, {:.2} s to begin", speed.factor, speed.first);
        speed.write(&self.naturals.models.dir)?;
        *self.naturals.speed.lock().unwrap() = Some(speed);
        if !speed.enough() {
            unload(&mut turn);
        }
        Ok(())
    }

    /// Deletes Supertonic's files.
    pub async fn remove_supertonic(self: &Arc<Self>) -> Result<()> {
        let models = self.supertonic.clone();
        let mut turn = self.turn().await;
        if matches!(*turn, Some(Speaker::Quick(_))) {
            unload(&mut turn);
        }
        tokio::task::spawn_blocking(move || models.remove()).await?
    }

    /// Makes a voice of a recording of somebody saying `text`.
    pub async fn learn(self: &Arc<Self>, name: String, samples: Vec<f32>, rate: u32, text: String) -> Result<Made> {
        let mut turn = self.turn().await;
        let speech = self.clone();
        tokio::task::spawn_blocking(move || {
            let file = speech.natural(&mut turn)?.learn(&samples, rate, &text)?;
            speech.naturals.voices.add(&name, &file)
        })
        .await?
    }

    /// Deletes a voice made here, and what was made ready of it; whether it was there.
    pub async fn unlearn(self: &Arc<Self>, id: String) -> Result<bool> {
        let mut turn = self.turn().await;
        let naturals = self.naturals.clone();
        tokio::task::spawn_blocking(move || {
            let found = naturals.voices.remove(&id)?;
            match turn.as_mut() {
                Some(Speaker::Natural(natural)) => natural.forget(&id),
                _ => natural::forget_all(&naturals.models.dir),
            }
            Ok(found)
        })
        .await?
    }

    /// Deletes the Qwen's model; the voices made stay for the next time.
    pub async fn remove_naturals(self: &Arc<Self>) -> Result<()> {
        let naturals = self.naturals.clone();
        // Before the turn: what goes on may hold it.
        let models = naturals.models.clone();
        tokio::task::spawn_blocking(move || models.stop()).await?;
        let mut turn = self.turn().await;
        if matches!(*turn, Some(Speaker::Natural(_))) {
            unload(&mut turn);
        }
        self.natural.store(false, Ordering::SeqCst);
        *naturals.speed.lock().unwrap() = None;
        tokio::task::spawn_blocking(move || naturals.models.remove()).await?
    }

    fn stt(&self) -> Result<Arc<dyn Stt>> {
        ensure!(self.models.ready(), NOT_READY);
        self.touch();
        self.stt.get(|| timed("recognizer", || speech_engine::load_stt(&self.models.dir)))
    }

    /// Notes a connection and loads the models for it.
    pub fn connect(self: &Arc<Self>) -> User {
        self.users.fetch_add(1, Ordering::SeqCst);
        self.touch();
        if self.models.ready() {
            let speech = self.clone();
            tokio::task::spawn_blocking(move || {
                if let Err(error) = speech.stt() {
                    eprintln!("speech: {error:#}");
                }
            });
            let speech = self.clone();
            tokio::spawn(async move {
                let mut turn = speech.turn().await;
                // The one that spoke last stays: whoever connected may well want it.
                if turn.is_some() {
                    return;
                }
                let result = tokio::task::spawn_blocking(move || {
                    let natural = speech.naturals.trouble().is_none();
                    if natural && (speech.natural.load(Ordering::SeqCst) || !speech.supertonic.ready()) {
                        speech.natural(&mut turn).map(drop)
                    } else if speech.supertonic.ready() {
                        speech.quick(&mut turn).map(drop)
                    } else {
                        Ok(()) // nobody speaks yet
                    }
                })
                .await;
                if let Ok(Err(error)) = result {
                    eprintln!("speech: {error:#}");
                }
            });
        }
        User(self.clone())
    }

    /// Unloads idle models and keeps used ones warm. Runs forever.
    pub async fn watch(self: Arc<Self>) {
        let mut warmed = Instant::now();
        loop {
            tokio::time::sleep(self.idle.min(WARM) / 4).await;
            let quiet = self.used.lock().unwrap().elapsed();
            if self.users.load(Ordering::SeqCst) == 0 {
                if quiet > self.idle {
                    let mut turn = self.turn().await;
                    // `|`: both.
                    if turn.take().is_some() | self.stt.clear() {
                        give_back();
                        eprintln!("speech: models unloaded after {} s without use", quiet.as_secs());
                    }
                }
            } else if quiet.min(warmed.elapsed()) > WARM && self.models.ready() {
                warmed = Instant::now();
                let speech = self.clone();
                let mut turn = self.turn().await;
                let _ = tokio::task::spawn_blocking(move || -> Result<()> {
                    let used = *speech.used.lock().unwrap();
                    speech.stt()?.transcribe(&[0.0; 8_000], &AtomicBool::new(false))?;
                    match turn.as_mut() {
                        Some(Speaker::Quick(tts)) => {
                            let hello = Sentence { text: "Yes.", voice: speech_engine::VOICES[0].0, speed: 1.0, language: "en", seed: None };
                            tts.say(&hello, &AtomicBool::new(false), &mut |_| {})?;
                        }
                        // Its weights lie in a file the system maps: nothing of them goes to swap.
                        Some(Speaker::Natural(_)) | None => {}
                    }
                    *speech.used.lock().unwrap() = used;
                    Ok(())
                })
                .await;
            }
        }
    }

    pub fn segmenter(&self, silence: Option<f32>) -> Segmenter {
        Segmenter::new(Settings { silence: silence.unwrap_or(self.vad.silence), ..self.vad.clone() })
    }

    /// Says `say` into `chunks`, each the number of its text and 16-bit PCM, sentence by sentence (Qwen: a few at a time); ends early once `stop` is set.
    pub async fn say(self: &Arc<Self>, say: Say, stop: Arc<AtomicBool>, chunks: mpsc::UnboundedSender<(usize, Vec<u8>)>) -> Result<()> {
        let mut turn = self.turn().await;
        if stop.load(Ordering::Relaxed) {
            return Ok(());
        }
        let speech = self.clone();
        tokio::task::spawn_blocking(move || {
            // The pause goes out with the sentence's first chunk.
            let send = |text: usize, samples: &[f32], gap: &mut usize| {
                if !samples.is_empty() && !stop.load(Ordering::Relaxed) {
                    let _ = chunks.send((text, pcm16(samples, std::mem::take(gap))));
                }
            };
            match &say.voice {
                Voice::Quick(voice) => {
                    let tts = speech.quick(&mut turn)?;
                    let all = say.texts.iter().enumerate().flat_map(|(n, text)| sentences(text).into_iter().map(move |one| (n, one)));
                    for (index, (n, text)) in all.enumerate() {
                        if stop.load(Ordering::Relaxed) {
                            break;
                        }
                        let mut gap = if index == 0 { 0 } else { gap() };
                        let sentence = Sentence { text: &text, voice, speed: say.speed.unwrap_or(DEFAULT_SPEED), language: say.language, seed: None };
                        tts.say(&sentence, &stop, &mut |samples| send(n, samples, &mut gap))?;
                    }
                }
                Voice::Natural(id) => {
                    let natural = speech.natural(&mut turn)?;
                    let until = std::cell::Cell::new(Instant::now() + say.heard);
                    let pieces: Vec<(usize, String)> =
                        say.texts.iter().enumerate().flat_map(|(n, text)| natural::pieces(text).into_iter().map(move |piece| (n, piece))).collect();
                    let mut rest: &[(usize, String)] = &pieces;
                    while !rest.is_empty() && !stop.load(Ordering::Relaxed) {
                        let heard = until.get().saturating_duration_since(Instant::now());
                        // The first one alone, for its first sound's sake.
                        let (now, later) = rest.split_at(if heard.is_zero() { 1 } else { rest.len().min(natural::TOGETHER) });
                        rest = later;
                        let texts: Vec<&str> = now.iter().map(|(_, text)| text.as_str()).collect();
                        let (started, mut silent) = (Instant::now(), true);
                        natural.say(id, say.language, &texts, heard, &stop, &mut |piece, samples| {
                            if std::mem::take(&mut silent) {
                                speech.begins.store(started.elapsed().as_millis() as u64, Ordering::Relaxed);
                            }
                            let length = Duration::from_secs_f64(samples.len() as f64 / f64::from(natural::SAMPLE_RATE));
                            until.set(until.get().max(Instant::now()) + length);
                            send(now[piece].0, samples, &mut 0);
                        })?;
                    }
                }
            }
            speech.touch();
            Ok(())
        })
        .await?
    }

    /// The text of a recording.
    pub async fn transcribe(self: &Arc<Self>, samples: Vec<f32>) -> Result<String> {
        self.decode(Arc::new(samples), &self.finals).await
    }

    async fn decode(self: &Arc<Self>, samples: Arc<Vec<f32>>, turns: &Semaphore) -> Result<String> {
        let _turn = turns.acquire().await?;
        let speech = self.clone();
        tokio::task::spawn_blocking(move || speech.stt()?.transcribe(&samples, &AtomicBool::new(false))).await??.context("no text")
    }

    /// The text of an utterance still in progress.
    pub async fn interim(self: &Arc<Self>, samples: Vec<f32>) -> Result<String> {
        self.decode(Arc::new(samples), &self.interims).await
    }
}

/// Decodes one connection's utterances, ahead of their end where a pause allows it.
pub struct Decoder {
    speech: Arc<Speech>,
    ahead: Option<Ahead>,
}

struct Ahead {
    samples: Arc<Vec<f32>>,
    /// Set once nobody needs it.
    stop: Arc<AtomicBool>,
    started: Arc<AtomicBool>,
    text: tokio::task::JoinHandle<Result<Option<String>>>,
}

impl Decoder {
    pub fn new(speech: Arc<Speech>) -> Self {
        Decoder { speech, ahead: None }
    }

    /// A pause: decodes `samples` now, in case they turn out to be the whole utterance.
    pub fn pause(&mut self, samples: Vec<f32>) {
        self.forget();
        if samples.len() > MAX_AHEAD {
            return;
        }
        let samples = Arc::new(samples);
        let (stop, started) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
        let (speech, audio, stopped, begun) = (self.speech.clone(), samples.clone(), stop.clone(), started.clone());
        let text = tokio::spawn(async move {
            let _turn = speech.aheads.acquire().await?;
            begun.store(true, Ordering::SeqCst);
            let engine = speech.clone();
            tokio::task::spawn_blocking(move || engine.stt()?.transcribe(&audio, &stopped)).await?
        });
        self.ahead = Some(Ahead { samples, stop, started, text });
    }

    /// The speaker went on, was reset or left: the decode is not needed.
    pub fn forget(&mut self) {
        if let Some(ahead) = self.ahead.take() {
            ahead.stop.store(true, Ordering::SeqCst);
        }
    }

    /// The utterance ended: its text, from the decode made ahead when that has exactly these samples.
    pub fn end(&mut self, samples: Vec<f32>) -> tokio::task::JoinHandle<Result<String>> {
        let speech = self.speech.clone();
        // One still waiting for its turn is dropped: finals have turns of their own.
        let same = self.ahead.as_ref().is_some_and(|ahead| ahead.started.load(Ordering::SeqCst) && *ahead.samples == samples);
        if let Some(ahead) = self.ahead.take_if(|_| same) {
            return tokio::spawn(async move { ahead.text.await??.context("the decode was stopped") });
        }
        self.forget();
        tokio::spawn(async move { speech.decode(Arc::new(samples), &speech.finals).await })
    }
}

impl Drop for Decoder {
    fn drop(&mut self) {
        self.forget();
    }
}

/// Samples of the pause between sentences.
pub fn gap() -> usize {
    (SAMPLE_RATE as f32 * GAP) as usize
}

/// `samples` as 16-bit PCM, after `gap` silent ones.
pub fn pcm16(samples: &[f32], gap: usize) -> Vec<u8> {
    let mut pcm = vec![0; gap * 2];
    pcm.reserve(samples.len() * 2);
    pcm.extend(samples.iter().flat_map(|s| ((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes()));
    pcm
}

/// Unloads who speaks, before another is loaded.
fn unload(turn: &mut Option<Speaker>) {
    if turn.take().is_some() {
        give_back();
    }
}

fn timed<T>(what: &str, load: impl FnOnce() -> Result<T>) -> Result<T> {
    let start = Instant::now();
    let loaded = load()?;
    eprintln!("speech: {what} loaded in {} ms", start.elapsed().as_millis());
    Ok(loaded)
}

/// Returns freed memory to the system: glibc keeps it otherwise.
fn give_back() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: takes no pointers and may run at any time.
    unsafe {
        libc::malloc_trim(0);
    }
}
