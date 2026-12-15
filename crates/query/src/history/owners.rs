use std::collections::HashMap;

use catch_domain::{ChatEntry, ChatImageSender, ChatKind};

struct Owner {
    id: String,
    kind: ChatKind,
    position: usize,
    anchor: usize,
}

pub(super) fn finish(mut rows: Vec<(String, ChatEntry)>) -> Vec<ChatEntry> {
    let mut owners: HashMap<_, _> = rows
        .iter()
        .enumerate()
        .filter(|(_, (_, entry))| matches!(entry.kind, ChatKind::User | ChatKind::Assistant | ChatKind::Tool))
        .map(|(position, (logical, entry))| {
            (
                logical.clone(),
                Owner { id: entry.id.clone(), kind: entry.kind.clone(), position, anchor: position },
            )
        })
        .collect();
    anchor_captions(&mut rows, &mut owners);
    rows.into_iter()
        .map(|(_, mut entry)| {
            if let Some(image) = &mut entry.image {
                image.tool_id =
                    image.tool_id.as_ref().and_then(|id| owners.get(id)).map(|owner| owner.id.clone());
                image.message_id = image
                    .message_id
                    .take()
                    .map(|id| owners.get(&id).map(|owner| owner.id.clone()).unwrap_or(id));
            }
            entry
        })
        .collect()
}

fn anchor_captions(rows: &mut [(String, ChatEntry)], owners: &mut HashMap<String, Owner>) {
    let mut changed = false;
    for (index, (_, entry)) in rows.iter().enumerate() {
        if entry.kind != ChatKind::Image {
            continue;
        }
        let Some(image) = entry.image.as_ref().filter(|image| image.tool_id.is_none()) else { continue };
        let Some(owner) = image.message_id.as_ref().and_then(|id| owners.get_mut(id)) else { continue };
        let kind = match image.sender {
            ChatImageSender::User => ChatKind::User,
            ChatImageSender::Assistant => ChatKind::Assistant,
        };
        if owner.kind == kind && index < owner.anchor {
            owner.anchor = index;
            changed = true;
        }
    }
    if !changed {
        return;
    }
    // Captions may first appear in a later replay; place them at their first image, preserving
    // every other row's order. Reorder by permutation rather than repeatedly shifting whole rows.
    let mut order: Vec<_> = (0..rows.len()).collect();
    order.sort_unstable_by_key(|&index| {
        let anchor = owners
            .get(&rows[index].0)
            .filter(|owner| owner.anchor < owner.position)
            .map(|owner| owner.anchor);
        (anchor.unwrap_or(index), usize::from(anchor.is_none()), index)
    });
    let mut destinations = vec![0; rows.len()];
    for (destination, origin) in order.into_iter().enumerate() {
        destinations[origin] = destination;
    }
    for index in 0..rows.len() {
        while destinations[index] != index {
            let destination = destinations[index];
            rows.swap(index, destination);
            destinations.swap(index, destination);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn several_captions_stay_at_their_first_images_without_reordering_other_messages() {
        let image = |id: &str, owner: &str| {
            let mut entry = catch_source::history::item(id, ChatKind::Image, id.into()).entry;
            entry.image = Some(catch_domain::ChatImage {
                sender: ChatImageSender::Assistant,
                message_id: Some(owner.into()),
                tool_id: None,
            });
            (id.into(), entry)
        };
        let caption = |id: &str| {
            (
                id.into(),
                catch_source::history::item(
                    format!("caption-{id}"),
                    ChatKind::Assistant,
                    format!("caption-{id}"),
                )
                .entry,
            )
        };
        let user = |id: &str| (id.into(), catch_source::history::item(id, ChatKind::User, id.into()).entry);
        let rows = finish(vec![
            image("image-a", "a"),
            user("next"),
            image("image-b", "b"),
            user("last"),
            caption("a"),
            caption("b"),
        ]);
        assert_eq!(
            rows.iter().map(|entry| entry.text.as_str()).collect::<Vec<_>>(),
            ["caption-a", "image-a", "next", "caption-b", "image-b", "last"]
        );
        assert_eq!(rows[1].image.as_ref().unwrap().message_id.as_deref(), Some("caption-a"));
        assert_eq!(rows[4].image.as_ref().unwrap().message_id.as_deref(), Some("caption-b"));
    }
}
