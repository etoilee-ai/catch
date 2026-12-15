//! What 我的提示词 shows: what the user sent agents, verbatim, and the sentences they reuse.

use serde::{Deserialize, Serialize};

use crate::{AgentId, Millis};

/// A prompt the user typed in a conversation, verbatim.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Prompt {
    pub agent: AgentId,
    pub session_id: String,
    /// The indexed file and record sequence, shared with the recorded conversation.
    pub record_id: String,
    /// `""` for an unclassified conversation.
    pub project_id: String,
    pub text: String,
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub at: Option<Millis>,
    /// The sentence this prompt is; prompts that count as the same sentence share it, and marking
    /// one as common marks the sentence.
    pub sentence: String,
    /// The sentence is in 常用 now: marked by the user, or repeated and not taken out.
    pub common: bool,
}

/// One entry of 常用.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CommonPrompt {
    /// A sentence the user sent `count` times, found by comparing the words of every prompt.
    Repeated {
        sentence: String,
        /// The wording the user sent most often, as they last sent it.
        text: String,
        count: u32,
        /// The other wordings that count as this sentence, each as last sent, most used first.
        variants: Vec<String>,
        #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
        last_at: Option<Millis>,
        /// The projects it was sent in, most recent first; `""` for unclassified conversations.
        project_ids: Vec<String>,
    },
    /// A sentence the user marked as common, as they last sent it.
    Marked { prompt: Prompt },
}

/// Everything 我的提示词 lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct MyPrompts {
    /// Every prompt, most recent first.
    pub prompts: Vec<Prompt>,
    /// 常用: repeated sentences, most often sent first, then the marked ones, most recent first.
    pub common: Vec<CommonPrompt>,
}
