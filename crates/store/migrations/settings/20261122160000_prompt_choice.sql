-- What the user decided about 常用 in 我的提示词: a wording they marked as common, one of a sentence
-- Catch found repeated that they took out, or one they put back or unmarked, which leaves it to
-- Catch's rules again. Keyed by a hash of the wording as Catch compares sentences, so the user's
-- own words stay in the index alone and an excluded directory leaves none behind. `decided`
-- orders the decisions: the latest about a sentence wins, also over one recorded for a wording
-- that was hidden when the user decided again.
CREATE TABLE prompt_choice (
    sentence TEXT PRIMARY KEY,
    choice TEXT NOT NULL CHECK (choice IN ('marked', 'removed', 'automatic')),
    decided INTEGER NOT NULL
);
