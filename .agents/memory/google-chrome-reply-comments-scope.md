---
name: Google Chrome Reply to Comments scope
description: Scope boundary between saved reply settings and future comment-reply automation.
---

Reply to Comments execution is explicitly authorized. Keep its source settings and per-profile replied-user history independent from Send DMs. Use each canonical Facebook profile URL for duplicate identity, while retaining the display name as the requested user history.

**Why:** The user first deferred execution, then explicitly requested the working automation. Facebook comment rows can change their rendered text after a reply, so the live row needs a stable marker for the remainder of that post scan.

**How to apply:** With Only Authors off, open posts with “View more comments” or “View more answers”; reply to visible comments and expand their “View N replies” threads. Persist confirmed profile identities immediately and leave the Send DMs scanner unchanged.

When Group Posts has Only Authors enabled, use the post's own accessible “Comment on [author]'s post” control, then use that post's top-level composer. The composer may appear inline in the feed or inside a post dialog. Identify the author from a unique matching profile link in the same post container; never use commenter/reply rows as targets. Persist the author after a confirmed top-level comment and skip further posts by that author.

**Why:** A live page structure exposed “Comment on Maezzyyangelo's post, 1 comment”, while the old view-more-only scan skipped the post. The Facebook post composer can also be inline rather than a dialog.

**How to apply:** Keep Only Authors discovery separate from normal reply mode. Match the author name in the comment control to one profile link scoped to the same post, mark/re-find that post safely, and verify the top-level composer and published comment before updating replied-user history.

Only Authors also honors the existing Skip Already Messaged option when it is enabled. This is separate from the mandatory replied-author history, which always prevents a second top-level comment by the same author.

**Why:** The user chose to keep the current message-history skip for Only Authors.

**How to apply:** Preserve the Skip Already Messaged gate in this mode; do not override it while enforcing replied-author deduplication.

For Group Posts discovery and open comment views, scroll with one native browser mouse-wheel event per step and verify the resulting scroll offset. Never set `scrollTop` directly as a substitute for wheel input.

**Why:** A real run logged repeated feed-scroll progress while the Facebook page did not visibly move; direct DOM scroll mutation did not trigger the page's native feed scrolling.

**How to apply:** Move the pointer into the selected visible scroll region, send one wheel event with a small viewport-relative delta, then confirm that the feed or comment container moved before logging a successful scroll.

Never treat a generic “Reply” button as a submit control; it opens the composer. Submit only through a distinct Send, Send reply, Comment, or Post control. If a non-empty draft remains, leave the post dialog open rather than discarding it, and preserve the original reply error if cleanup also fails.

**Why:** A real run left an unsent draft and raised Facebook's discard prompt. The cleanup failure masked the original submit failure, and the generic Reply fallback could click the composer-opening control again.

**How to apply:** Mark visible editors before opening Reply, then bind the unique newly rendered composer even when Facebook places it beside (not inside) the comment row. Record Facebook's author mention as prefilled text so cleanup only treats text added after that prefill as an unsent draft. Submit through a uniquely labeled control or the unique blue icon beside the active editor, using its live screen position for one mouse click; never treat the row's Reply trigger as submit. Log composer controls and published-reply confirmation separately, and never click the post X while a real draft remains.

Confirm published replies across the entire post dialog, not only inside the original comment row. Facebook can render a successfully posted reply in a sibling node, so a row-local text check falsely reports failure and closes the post before remaining comments are processed. Compare the dialog-wide occurrence count before and after submission while also confirming the composer draft cleared.

**Why:** A real run visibly published the reply, but the row-local confirmation returned zero and aborted the post scan.

**How to apply:** Capture the dialog-wide baseline before opening the reply composer, then require a new matching rendered message anywhere in the dialog and no remaining draft before advancing to another commenter.

When a Facebook comment row explicitly says “Commented on by [the same profile name]”, treat that row as authored by the current account and skip it before opening Reply. Facebook may expose the attribution link as the row's apparent author, so ordinary duplicate-user history does not protect against replying to the bot's own comment.

**Why:** A live run selected “Daniel Shaw” from Facebook's own-comment attribution and posted another reply to the current account.

**How to apply:** Compare the row's normalized attribution text with its detected profile name, skip the matching self-authored row, and log the reason. Do not skip other users' rows or their replies.

Keep submit-button lookup inside the nearest ancestor containing only the active reply editor. Exclude labeled GIF/sticker/media controls, scroll the selected send button into view, recompute its live center, and require `elementFromPoint` to resolve inside that button before clicking. Preserve the selected comment row by its marker even if the composer scrolls it out of view.

**Why:** An adjacent GIF control was clicked when the reply composer was clipped inside Facebook's scrollable post dialog.

**How to apply:** If the button remains clipped, covered, or ambiguous after scrolling, stop without clicking a nearby control; log the failure and leave the unsent draft open.

“Refresh Each Execution” is the opt-in repeat setting for Reply to Comments. Each scheduled reply run reloads its configured source pages and starts its scan at the top, even when Continue Where I Left Off is enabled. In a mixed run, an unchecked setting must not repeat the reply task, though Send DMs may continue on its own schedule.

**Why:** The user requested that this checkbox schedule the next Reply to Comments execution and refresh each source before starting from the top.

**How to apply:** Keep the repeat flag in the persisted reply task and scheduler body; reset only the reply cursor and processed-post list for its next run, leaving Send DM progress and replied-user history independent.

When restoring a scheduled execution after an API restart, honor a saved future due time and run one overdue execution once. If the saved state says an execution was already in progress, do not replay that partial execution; schedule the next normal interval instead.

**Why:** Replaying a process-interrupted Facebook action could duplicate a partially completed reply or message, while dropping the schedule would silently stop all future runs.

**How to apply:** Persist the due time and running phase before execution starts. Restore an overdue-but-not-started run once; for an interrupted run, keep the recurrence enabled without replaying its old action.
