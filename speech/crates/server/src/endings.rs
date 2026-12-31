//! Ends an utterance before its whole pause has passed, when the speaker sounds finished, and lets it last longer when
//! not: the engine's `Ends`, asked from the pause's first 0.2 s on, again and again while it lasts. Off unless somebody
//! asks for it (`VOICE_TURN_END`, or `turn` in a client's `vad`). The segmenter's pause is then the longest wait.
//!
//! **Without an answer the fixed pause decides**, as if this were off: while the model is downloaded or loaded, when it
//! fails, and where it is too slow to answer in time. The first answer in a pause puts it in charge.
//!
//! It never waits for the model: the question goes to a thread of its own, and an answer that comes after the speaker
//! went on is dropped. The text is there by then: it was decoded when the pause began.

use crate::segmenter::{Event, Segmenter, RATE};
use crate::vad::WINDOW;
use crate::speech::Speech;
use speech_engine::Heard;
use std::sync::Arc;
use tokio::task::JoinHandle;

/// From this much silence on (seconds) this sure is enough: sure, it is sent at once; unsure, after about the usual pause;
/// and only somebody who clearly goes on gets the whole of the longest wait.
const ENOUGH: &[(f32, f32)] = &[(0.0, 0.7), (0.6, 0.6), (1.0, 0.45), (1.3, 0.35)];
/// The same for a word alone, less than `WORD` seconds of speech: "Ja." tells the model little (0.25 to 0.5), and is a whole answer.
const ENOUGH_WORD: &[(f32, f32)] = &[(0.0, 0.7), (0.6, 0.6), (1.0, 0.25)];
const WORD: f32 = 0.6;

/// Samples of silence between two questions.
const AGAIN: usize = 3 * WINDOW;

fn enough(spoken: f32, silent: f32, sure: f32) -> bool {
    let steps = if spoken < WORD { ENOUGH_WORD } else { ENOUGH };
    steps.iter().rev().find(|(from, _)| silent >= *from).is_some_and(|(_, least)| sure >= *least)
}

/// What the model has heard of an utterance: goes to the thread and comes back with the answer.
#[derive(Default)]
struct Hearing {
    utterance: u64,
    samples: Vec<f32>,
    heard: Heard,
}

pub struct Endings {
    speech: Arc<Speech>,
    on: bool,
    /// The pause that ends an utterance while the model does not answer.
    fixed: f32,
    /// It failed: it is not asked again on this connection.
    broken: bool,
    /// The utterance of the last answer, and the samples of it that was about.
    answered: (u64, usize),
    hearing: Option<Hearing>,
    asked: Option<JoinHandle<Option<(Hearing, f32)>>>,
    /// Samples of the utterance at the last question.
    last: usize,
}

impl Endings {
    pub fn new(speech: Arc<Speech>, asked: Asked) -> Self {
        let mut endings = Endings {
            fixed: speech.pause(), speech, on: false, broken: false, answered: (0, 0), hearing: None, asked: None, last: 0,
        };
        endings.set(Asked { turn: asked.turn.or(Some(endings.speech.turn_end)), ..asked });
        endings
    }

    /// What is left out stays as it is.
    pub fn set(&mut self, asked: Asked) {
        self.fixed = asked.fixed.unwrap_or(self.fixed);
        if let Some(on) = asked.turn {
            self.on = on;
            if on {
                self.speech.want_ends();
            }
        }
    }

    /// `Segmenter::stalled`: no audio comes, so there is nothing to ask about, and the fixed pause counts.
    pub fn stalled(&self, segmenter: &Segmenter, idle: f32) -> bool {
        let earlier = if self.on { (segmenter.silence() - self.fixed).max(0.0) } else { 0.0 };
        segmenter.stalled(idle + earlier)
    }

    /// Whether the model has answered in this pause of `silent` seconds.
    fn heard_from(&self, segmenter: &Segmenter, silent: f32) -> bool {
        let (utterance, samples) = self.answered;
        utterance == segmenter.utterances && since(segmenter, samples).is_some_and(|since| since < silent)
    }

    /// After the segmenter took audio: asks when it is time to, and ends the utterance after the fixed pause when no
    /// answer came.
    pub fn listen(&mut self, segmenter: &mut Segmenter) -> Option<Event> {
        let silent = segmenter.silent().filter(|_| self.on)?;
        if segmenter.lasted(self.fixed) && !self.heard_from(segmenter, silent) {
            return segmenter.finish();
        }
        self.ask(segmenter);
        None
    }

    fn ask(&mut self, segmenter: &Segmenter) {
        if self.asked.is_some() || self.broken || !self.speech.ends.ready() {
            return;
        }
        let Some(audio) = segmenter.partial() else { return };
        let mut hearing = self.hearing.take().filter(|hearing| hearing.utterance == segmenter.utterances).unwrap_or_else(|| {
            self.last = 0;
            Hearing { utterance: segmenter.utterances, ..Default::default() }
        });
        if audio.len() < self.last + AGAIN {
            self.hearing = Some(hearing);
            return;
        }
        self.last = audio.len();
        hearing.samples.extend_from_slice(&audio[hearing.samples.len()..]);
        let speech = self.speech.clone();
        self.asked = Some(tokio::task::spawn_blocking(move || match speech.finished(&mut hearing.heard, &hearing.samples) {
            Ok(sure) => Some((hearing, sure)),
            Err(error) => {
                eprintln!("endings: {error:#}");
                None
            }
        }));
    }

    /// The next answer; never, when nothing was asked. May be dropped and called again at any point.
    pub async fn answer(&mut self) -> Answer {
        let Some(asked) = &mut self.asked else { return std::future::pending().await };
        let answer = asked.await.ok().flatten();
        self.asked = None;
        match answer {
            Some((hearing, sure)) => {
                let answer = Answer { utterance: hearing.utterance, samples: hearing.samples.len(), sure };
                self.answered = (answer.utterance, answer.samples);
                self.hearing = Some(hearing);
                answer
            }
            None => {
                self.broken = true;
                Answer { utterance: 0, samples: 0, sure: 0.0 }
            }
        }
    }
}

/// What a client asks for: `turn`, and the pause that counts while the model does not answer.
#[derive(Clone, Copy, Default)]
pub struct Asked {
    pub turn: Option<bool>,
    pub fixed: Option<f32>,
}

/// Seconds of the utterance in progress after its first `samples`.
fn since(segmenter: &Segmenter, samples: usize) -> Option<f32> {
    Some(segmenter.partial()?.len().checked_sub(samples)? as f32 / RATE as f32)
}

/// How sure the model is that the speaker had finished `samples` into the utterance.
pub struct Answer {
    utterance: u64,
    samples: usize,
    sure: f32,
}

impl Answer {
    /// Ends the utterance when that is enough and nobody has spoken since the question.
    pub fn finish(&self, segmenter: &mut Segmenter) -> Option<Event> {
        let silent = segmenter.silent()?;
        let since = since(segmenter, self.samples)?;
        // A pause shorter than what passed since is another one.
        (segmenter.utterances == self.utterance && since < silent && enough(segmenter.spoken(), silent - since, self.sure)).then(|| segmenter.finish())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Models;
    use crate::segmenter::Settings;
    use crate::speech::Naturals;
    use speech_engine::{Ends, ModelFile};
    use std::sync::Mutex;

    /// Says one of these after another, and that nothing follows; notes how much it was given.
    struct Script(Mutex<(Vec<f32>, Vec<usize>)>);
    impl Ends for Script {
        fn finished(&self, _: &mut Heard, samples: &[f32]) -> f32 {
            if samples.is_empty() {
                return 0.0; // loaded ahead, nobody spoke
            }
            let mut script = self.0.lock().unwrap();
            script.1.push(samples.len());
            if script.0.is_empty() { 0.0 } else { script.0.remove(0) }
        }
    }

    fn speech(name: &str, says: Vec<f32>) -> (Arc<Speech>, Arc<Script>) {
        let dir = std::env::temp_dir().join(format!("pi-speech-endings-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("model"), "x").unwrap();
        let file: &'static ModelFile = Box::leak(Box::new(ModelFile { path: "model", url: "", size: 1, sha256: "00000000" }));
        let models = |name: &str| Arc::new(Models::of(dir.join(name), vec![file], &[]));
        let script = Arc::new(Script(Mutex::new((says, vec![]))));
        let speech = Speech::new(models("none"), models("none"), models(""), Naturals::new(models("none"), dir.join("voices")));
        speech.hears_ends_with(script.clone());
        (speech, script)
    }

    /// Speech for `spoken` windows of 32 ms, then `silent` ones, over and over; the events, and when each came (windows).
    async fn run(speech: Arc<Speech>, on: bool, pattern: &[(usize, usize)]) -> Vec<(usize, Event)> {
        let mut endings = Endings::new(speech, Asked { turn: Some(on), fixed: None });
        talk(&mut endings, pattern, true).await
    }

    /// `run` on a connection there is already; without `wait` no answer ever comes in time.
    async fn talk(endings: &mut Endings, pattern: &[(usize, usize)], wait: bool) -> Vec<(usize, Event)> {
        let mut segmenter = Segmenter::new(Settings { silence: 2.0, ..Default::default() });
        let probabilities: Vec<f32> = pattern.iter().flat_map(|(spoken, silent)| [vec![0.9; *spoken], vec![0.0; *silent]].concat()).collect();
        segmenter.follow(probabilities.clone().into_iter());
        let mut events = vec![];
        for window in 0..probabilities.len() {
            let sound: Vec<f32> = (0..512).map(|n| (window * 512 + n) as f32 * 1e-6).collect();
            events.extend(segmenter.accept(&sound).into_iter().map(|event| (window, event)));
            events.extend(endings.listen(&mut segmenter).map(|event| (window, event)));
            if wait && endings.asked.is_some() {
                events.extend(endings.answer().await.finish(&mut segmenter).map(|event| (window, event)));
            }
        }
        events
    }

    fn ends(events: &[(usize, Event)]) -> Vec<(usize, &Vec<f32>)> {
        events.iter().filter_map(|(at, event)| if let Event::End(samples) = event { Some((*at, samples)) } else { None }).collect()
    }

    #[test]
    fn less_is_enough_the_longer_it_is_silent() {
        assert!(enough(3.0, 0.2, 0.95) && !enough(3.0, 0.2, 0.5) && enough(3.0, 1.3, 0.4) && !enough(3.0, 1.9, 0.1));
        assert!(enough(0.4, 1.0, 0.3) && !enough(0.4, 0.9, 0.3), "a word alone");
        for steps in [ENOUGH, ENOUGH_WORD] {
            assert!(steps.windows(2).all(|two| two[0].0 < two[1].0 && two[0].1 > two[1].1));
        }
    }

    #[tokio::test]
    async fn sent_at_once_when_finished_and_waited_for_when_not() {
        let pattern = [(30, 100), (30, 100)];
        // The first is finished at the first question; the second never is.
        let (speech, script) = speech("both", vec![0.99]);
        let events = run(speech.clone(), true, &pattern).await;
        let found = ends(&events);
        assert_eq!(found.len(), 2);
        assert!((30 + 6..30 + 9).contains(&found[0].0), "after 0.2 s: {}", found[0].0);
        assert!((160 + 69..160 + 73).contains(&found[1].0), "after the whole pause: {}", found[1].0);
        // The text was decoded for exactly these samples.
        let ahead: Vec<&Vec<f32>> = events.iter().filter_map(|(_, event)| if let Event::Pause(samples) = event { Some(samples) } else { None }).collect();
        assert_eq!(ahead, found.iter().map(|(_, samples)| *samples).collect::<Vec<_>>());
        let given = script.0.lock().unwrap().1.clone();
        assert!(given.len() > 15 && given.len() < 25, "asked every 0.1 s: {}", given.len());
        // Off: the pause alone, nobody asked.
        let (speech, script) = self::speech("off", vec![0.99]);
        let events = run(speech, false, &pattern).await;
        assert!(ends(&events)[0].0 > 30 + 68 && script.0.lock().unwrap().1.is_empty());
    }

    #[tokio::test]
    async fn a_pause_to_think_is_not_the_end() {
        let (speech, _) = speech("think", [vec![0.05; 15], vec![0.99]].concat());
        // 1.6 s of thinking, then the rest.
        let events = run(speech, true, &[(30, 50), (30, 60)]).await;
        let found = ends(&events);
        assert_eq!(found.len(), 1);
        assert!((110 + 6..110 + 14).contains(&found[0].0), "{}", found[0].0);
        assert!(found[0].1.len() > 105 * 512, "both parts in one: {}", found[0].1.len());
    }

    /// Windows from the last word to the end of the only utterance: 30 of speech, then silence.
    async fn wait_for(endings: &mut Endings, wait: bool) -> usize {
        endings.hearing = None; // another segmenter counts from 1 again
        endings.answered = (0, 0);
        let events = talk(endings, &[(30, 100)], wait).await;
        let found = ends(&events);
        assert_eq!(found.len(), 1);
        let ahead = events.iter().find_map(|(_, event)| if let Event::Pause(samples) = event { Some(samples) } else { None });
        assert_eq!(ahead, Some(found[0].1), "the text decoded ahead still fits");
        found[0].0 - 29
    }

    /// 0.8 s and the quarter more; 2 s and that.
    const FIXED: std::ops::Range<usize> = 33..36;
    const LONGEST: std::ops::Range<usize> = 70..74;

    #[tokio::test]
    async fn the_fixed_pause_decides_until_the_model_is_there() {
        let dir = std::env::temp_dir().join(format!("pi-speech-endings-late-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let body = b"model".to_vec();
        let (url, _) = crate::models::tests::serve(body.clone(), usize::MAX);
        let there = Arc::new(Models::of(dir.join("ends"), vec![crate::models::tests::file(url, &body, None)], &[]));
        let none = Arc::new(Models::of(dir.join("none"), vec![crate::models::tests::file("http://127.0.0.1:9/model".into(), &body, None)], &[]));
        let speech = Speech::new(none.clone(), none.clone(), there.clone(), Naturals::new(none, dir.join("voices")));
        speech.hears_ends_with(Arc::new(Script(Mutex::new((vec![], vec![])))));
        let mut endings = Endings::new(speech.clone(), Asked { turn: Some(false), fixed: None });
        endings.on = true; // without its download
        assert!(FIXED.contains(&wait_for(&mut endings, true).await), "missing: the usual pause");
        endings.set(Asked { turn: None, fixed: Some(1.2) });
        assert!((45..48).contains(&wait_for(&mut endings, true).await), "missing: the person's own");
        endings.set(Asked { turn: Some(true), fixed: Some(0.8) });
        while !there.ready() {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        // On the same connection, nobody touched anything: it says "goes on", so the longest wait counts.
        assert!(LONGEST.contains(&wait_for(&mut endings, true).await), "there: it decides");
        assert!(FIXED.contains(&wait_for(&mut endings, false).await), "too slow to answer: the usual pause");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn the_fixed_pause_decides_when_the_model_fails() {
        let (speech, _) = speech("fails", vec![]);
        speech.forget_ends(); // it loads the file, which is none of a model
        let mut endings = Endings::new(speech, Asked { turn: Some(true), fixed: None });
        assert!(FIXED.contains(&wait_for(&mut endings, true).await));
        assert!(endings.broken && FIXED.contains(&wait_for(&mut endings, true).await), "and it is not asked again");
    }

    #[tokio::test]
    async fn a_stall_counts_by_the_fixed_pause() {
        let (speech, _) = speech("stall", vec![]);
        let mut segmenter = Segmenter::new(Settings { silence: 2.0, ..Default::default() });
        segmenter.follow(vec![0.9; 30].into_iter());
        segmenter.accept(&vec![0.1; 30 * 512]);
        let mut endings = Endings::new(speech, Asked { turn: Some(true), fixed: None });
        assert!(!endings.stalled(&segmenter, 1.0) && endings.stalled(&segmenter, 1.2));
        endings.set(Asked { turn: Some(false), fixed: None });
        assert!(!endings.stalled(&segmenter, 1.2) && endings.stalled(&segmenter, 2.4));
    }

    #[test]
    fn says_what_is_wrong_with_a_pause() {
        let parse = |body: serde_json::Value| crate::listen::parse_turn(&body);
        assert_eq!(parse(serde_json::json!({ "turn": true, "fixed": 9 })).err(), Some("fixed must be 0.3-2.0 s".into()));
        assert!(parse(serde_json::json!({})).is_ok_and(|asked| asked.turn.is_none() && asked.fixed.is_none()));
        assert!(parse(serde_json::json!({ "turn": false, "fixed": 1.2 })).is_ok_and(|asked| asked.turn == Some(false) && asked.fixed == Some(1.2)));
    }

    #[tokio::test]
    async fn an_answer_too_late_counts_for_nothing() {
        let mut segmenter = Segmenter::new(Settings::default());
        segmenter.follow([vec![0.9; 30], vec![0.0; 10], vec![0.9; 10], vec![0.0; 8]].concat().into_iter());
        segmenter.accept(&vec![0.1; 40 * 512]);
        let answer = Answer { utterance: segmenter.utterances, samples: segmenter.partial().unwrap().len(), sure: 1.0 };
        segmenter.accept(&vec![0.1; 5 * 512]);
        assert!(answer.finish(&mut segmenter).is_none(), "somebody speaks");
        segmenter.accept(&vec![0.1; 13 * 512]);
        assert!(segmenter.silent().is_some() && answer.finish(&mut segmenter).is_none(), "another pause");
        let answer = Answer { samples: segmenter.partial().unwrap().len(), ..answer };
        assert!(matches!(answer.finish(&mut segmenter), Some(Event::End(_))) && !segmenter.speaking);
        assert!(answer.finish(&mut segmenter).is_none(), "it ended already");
    }
}
