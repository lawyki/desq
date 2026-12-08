# Backlog

Small fixes noted while using Desq. Not urgent; pick up when convenient.

- **Parts shown on a task without parts (8 Dec):** a task that has no a)/b) parts showed the parts UI enabled, and the task was in neither part. Reproduce: open several tasks in a set, including one Tiger had split into parts by hand, then a plain one; check whether `parts` state leaks from the previously open task.
- **Inbox tasks with a) b) in the statement (8 Dec):** task files from chats wrote "a) … b) …" inside one statement, so Tiger had to split by hand. Writers should use the parts format (`## a) Task (EN)`, `## a) Answer`, …) with points per part. Consider also offering "Split into parts" automatically on import when a statement has a)/b) lines.
- **"1 conflict" in the Drive line (8 Dec):** stays visible; check what it points to and whether it can be resolved from the link.
