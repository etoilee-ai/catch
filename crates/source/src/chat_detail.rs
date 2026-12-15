//! Shared presentation of validated source and retained live detail bodies.

use catch_domain::{
    ChatDetail, ChatDetailBlock, ChatDetailFormat, ChatDetailText, ChatDetailView, ChatTerminal,
};
use serde_json::{Value, value::RawValue};

mod image;
pub(crate) mod patch;

use crate::history::{block_text, file_diff};

pub fn project(
    raw: String,
    format: Option<ChatDetailFormat>,
    terminal: Option<ChatTerminal>,
    is_image: bool,
) -> ChatDetail {
    if is_image {
        return ChatDetail { view: image::project(&raw), copy: ChatDetailText::Raw, raw };
    }
    let (output, reference) = output_prefix(&raw, terminal.as_ref());
    if format == Some(ChatDetailFormat::Text) {
        return ChatDetail {
            view: ChatDetailView::Text { text: reference.clone(), terminal },
            copy: reference,
            raw,
        };
    }
    let blocks = parse_blocks(&raw);
    let view = match &blocks {
        Some(blocks) => ChatDetailView::Blocks {
            blocks: blocks
                .iter()
                .flat_map(|(source, block)| {
                    patch::hunks(block).unwrap_or_else(|| vec![project_block(source, block, format)])
                })
                .collect(),
            render_raw: blocks.iter().any(|(_, block)| !block.is_object() && !block.is_array()),
        },
        None => ChatDetailView::Raw,
    };
    let copy = if output.len() == raw.len() {
        let text_only = blocks
            .as_ref()
            .is_some_and(|blocks| blocks.iter().all(|(_, block)| block_text(block, format).is_some()));
        if text_only { ChatDetailText::TextBlocks } else { reference }
    } else {
        parse_blocks(output)
            .and_then(|blocks| copy_blocks(&blocks, format))
            .map_or(reference, |text| ChatDetailText::Owned { text })
    };
    ChatDetail { raw, view, copy }
}

fn output_prefix<'a>(raw: &'a str, terminal: Option<&ChatTerminal>) -> (&'a str, ChatDetailText) {
    let Some(limit) = terminal.and_then(|terminal| terminal.output_utf16) else {
        return (raw, ChatDetailText::Raw);
    };
    let mut units = 0;
    for (offset, character) in raw.char_indices() {
        let next = units + character.len_utf16() as u32;
        if next > limit {
            return (&raw[..offset], ChatDetailText::Prefix { utf16: units });
        }
        units = next;
    }
    (raw, ChatDetailText::Raw)
}

/// Unknown blocks keep their source text, so each block also retains its unparsed slice.
fn parse_blocks(text: &str) -> Option<Vec<(&RawValue, Value)>> {
    let blocks = serde_json::from_str::<Vec<&RawValue>>(text).ok().filter(|blocks| !blocks.is_empty())?;
    blocks.into_iter().map(|source| Some((source, serde_json::from_str(source.get()).ok()?))).collect()
}

fn copy_blocks(blocks: &[(&RawValue, Value)], format: Option<ChatDetailFormat>) -> Option<String> {
    blocks
        .iter()
        .map(|(_, block)| block_text(block, format))
        .collect::<Option<Vec<_>>>()
        .map(|parts| parts.join("\n\n"))
}

fn project_block(source: &RawValue, block: &Value, format: Option<ChatDetailFormat>) -> ChatDetailBlock {
    if let Some((path, old_text, new_text)) = file_diff(block) {
        return ChatDetailBlock::FileDiff {
            path: path.to_owned(),
            old_text: old_text.map(str::to_owned),
            new_text: new_text.to_owned(),
        };
    }
    match block_text(block, format) {
        Some(text) => ChatDetailBlock::Text { text: text.to_owned() },
        None => ChatDetailBlock::Unknown { json: source.get().to_owned() },
    }
}

#[cfg(test)]
mod tests;
