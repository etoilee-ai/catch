# Empty attached chats

An attached Codex side chat with no message of its own is not listed as an independent conversation.
It does not increase the home/project counts or match a conversation-title search. When a user
message, image-only prompt or assistant reply is recorded in that chat, normal listing resumes.
Source titles and injected model context do not make it a conversation.

This rule requires the source's explicit `attached_thread: true` marker. An ordinary fork may
inherit its history from another file, so zero newly recorded turns alone never hides it. Archived
conversations retain their existing filter behavior. No new controls, labels or page layouts are
introduced.

The source and Catch archive remain untouched by this display decision. The shared read model
applies it to the home and project pages, counts and search together.
