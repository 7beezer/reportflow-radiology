---
name: PDF page margins across pages
description: How to ensure react-pdf renders correct margins on page 2 and beyond.
---

## Rule
`paddingHorizontal` (and `paddingVertical`) on a `<View>` only applies at the boundaries of that View — it does NOT re-apply on continuation pages when content overflows to page 2+. Page-level padding applies on every page.

## Fix
Set `paddingHorizontal` on the `<Page>` element itself. For full-bleed elements that must span edge-to-edge on page 1 (e.g. header image, header bar), counteract the page padding with negative margins:

```tsx
const PAGE_PAD = 36;

const S = StyleSheet.create({
  page: { paddingHorizontal: PAGE_PAD, paddingBottom: 48 },
  headerBar: {
    marginLeft: -PAGE_PAD, marginRight: -PAGE_PAD,
    paddingHorizontal: PAGE_PAD,  // restore inner alignment
  },
  headerImage: { marginLeft: -PAGE_PAD, marginRight: -PAGE_PAD },
  body: { paddingTop: 24 },  // NO paddingHorizontal here
});
```

Also: `position: absolute` fixed elements (page numbers) are relative to the content box (inside padding), so set `right: 0` not `right: 36` when page has padding.

**Why:** react-pdf Views are not "repeating" containers — only Page-level styles recur on every page.
