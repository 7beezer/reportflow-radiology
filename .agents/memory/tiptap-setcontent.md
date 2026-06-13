---
name: Tiptap setContent API change
description: The second argument to editor.commands.setContent() changed from boolean to SetContentOptions in Tiptap v2.x+
---

The call `editor.commands.setContent(html, false)` produces a TypeScript error:
`Type 'false' has no properties in common with type 'SetContentOptions'`

**Why:** The Tiptap team changed the signature — the `emitUpdate` boolean was replaced with a `SetContentOptions` object.

**How to apply:** Simply omit the second argument: `editor.commands.setContent(html)`. The default is no update emission, which is the same as passing `false` used to be.
