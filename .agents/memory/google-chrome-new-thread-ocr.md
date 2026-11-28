---
name: Facebook new-thread OCR
description: OCR and history rules for Facebook Messenger's new-conversation panel.
---

Facebook's profile-card text—such as “1.3K people follow this,” “Model,” and “When you send a message … public info”—is not conversation history. The settled “When you send a message … public info” notice confirms an empty thread even when arbitrary profile details share its panel; actual message rows still take precedence. Ignore rows containing only default profile information. OCR artifacts from the tiny composer toolbar below the notice are not message history. Use Facebook's chat DOM as the normal source for empty/existing history and sent-message confirmation; packaged Windows Electron may not have Tesseract. Use screenshot OCR only when DOM history is unavailable, and let missing OCR fail closed without throwing before typing.

A configured “Message to DM” phrase can confirm a previous outgoing message only when the same phrase is visible in a DOM-confirmed message row. The UI splits alternatives on `!!` before passing them to the API.

**Why:** Facebook's default profile card and tiny compose icons were mistaken for prior messages, and the packaged Windows build can lack the `tesseract` executable. Requiring OCR before the DOM history check stopped the macro before it clicked the composer.

**How to apply:** Check the selected chat's live DOM first, accept the settled explicit new-chat notice despite unrelated profile text, and retain tests for empty threads, actual rows, and configured-message matches. OCR is a fallback only, never a prerequisite for a DOM-confirmed empty chat or visible sent message.
