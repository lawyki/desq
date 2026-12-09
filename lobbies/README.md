# Lobbies (task content)

Written by the content chat; the app builds its public JSON from here at deploy time.

- `index.json`: lobby ids in display order (school lobbies first, then purple ones).
- `<lobby>/lobby.json`: `id`, `title`, `courses`, `kind` ("school" or "purple"), `blurb`, `intro` (Markdown), `topics` (`id`, `title`, `blurb`, in display order), `covers` (every course-map and "beyond" item, each naming the topics that practise it).
- `<lobby>/<topic>/<level>-<nn>-<slug>.md`: one Desq task file per task. Level: `m` mechanical (white, drill), `1` = set I (grey, drill), `2` = set II (green, scored: the first grading locks), `pink` = set III (pink, drill). `nn` is the order inside the set. A second set of the same level: `<level>s2-<nn>-<slug>.md`.
- Front matter repeats `lobby`, `topic`, `level` and `gradingMode`. The same keys in a file dropped into Drive's `Desq/Inbox` put the task into that lobby, topic and level.
- packRef (stable id) = `<lobby>/<topic>/<file name without .md>`. Renaming a file changes its packRef, so don't, once published.
- Every task: English and Finnish statements, marking guidelines starting with `Answer:`, answers checked by computer algebra before committing.
