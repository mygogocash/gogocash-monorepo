# ProofPhoto

Proof-of-purchase photos on a claim: small thumbnails that open a full-size viewer, each with a download button.

## When to use

- In the claim panel's details, on the "Proof of purchase" row, with one thumbnail for each photo the member uploaded.
- In the viewer, to read the whole photo, with who uploaded it, when, and the file name.

Not for:

- Editing, cropping or marking up a photo. The viewer only shows and saves it.
- A claim with no proof. Show the plain line "No proof attached" instead.

## What you provide

Thumbnails (one per photo, read from the claim's proof line, such as "2 photos · order page, payment slip")

- `label`: the kind of proof with a capital first letter. Examples: "Order page", "Payment slip".
- `src`: the image URL.
- `viewLabel`: the thumbnail's name. Example: "View order page photo".
- `view`: opens the viewer for that photo.
- `saveLabel`: the download button's name. Example: "Save order page photo".
- `save`: downloads the photo. The approved pages leave this as a no-op, so wire it before build.

Viewer (one photo at a time)

- `title`: the proof kind and the brand. Example: "Payment slip · Shopee TH".
- `meta`: who uploaded it, when, and the file name. Example: "Uploaded by the member · 14/10/2026 · 20:41 · payment-slip.webp".
- `src`: the image URL. Shown 300px wide, or narrower on a small screen.
- `close`: closes the viewer.
- `saveLabel` and `save`: the Save photo button. The same no-op applies.

## Anatomy and sizes

Proof row (in the claim details)
- Label column 128px, `ink-muted`. The value column is flexible and wraps, with 8px gaps and 4px vertical padding.

Thumbnail (one per photo)
- Column, 100px wide, 4px gap between the image and its label row.
- Image button: 100 × 76 px, `radius-md` (8px), 1px `line` border, `subtle` fill, clipped, zoom-in cursor.
- Image: fills the button, `object-fit: cover`, `object-position: top`.
- Label row: `caption` (12/16), `ink-muted`, 2px gap. The label wraps if it must.
- Download button: 24 × 24 px, `radius-sm` (6px), transparent, `ink-muted`, 14px icon.

Viewer
- Dialog: 560px wide, or the full width on a small screen. `surface`, `radius-2xl` (14px), `shadow-dialog`, clipped to its corners.
- Header: padding 14px 16px, 12px gap, 1px `line` bottom border. Title: `card-title` (16/24, 700). Meta under the title: `caption` in `ink-faint`, 2px gap.
- Close icon button: 36 × 36 px, `radius-md` (8px), transparent, `ink-muted`, 18px icon.
- Body: padding 20px, `subtle` fill. Photo: 300px wide, `radius-lg` (10px), 1px `line` border, no shadow. The source's soft shadow has no themed token, and a light shadow reads as a halo in dark.
- Footer: padding 12px 16px, 1px `line` top border, right aligned, 8px gap.
  - Close: 40px high, 16px side padding, `radius-md` (8px), `surface-raised` fill, `line` border, `ink` text, weight 500.
  - Save photo: 40px high, 16px side padding, `radius-md` (8px), `accent` fill and border, `on-accent` text, weight 500, a 14px download icon and an 8px gap.

## States

- Thumbnail: default. A click opens the viewer for that photo.
- Viewer open: one photo at a time. The approved page dims the panel behind the viewer with a 55% ink scrim. There is no scrim token, so this card shows the dialog on `page` instead.
- No proof: the row reads "No proof attached" in `ink-muted`, with no thumbnails.

## Do / Don't

- Do label each thumbnail with its proof kind, such as "Order page" or "Payment slip".
- Do show the upload date, time and file name in the viewer's meta line.
- Do give each icon-only download button an `aria-label` and a matching `title`.
- Don't crop, rotate or edit a photo. The viewer only shows and saves it.

## Source

- `parts/blocks_d.html` `ln.hasPhotos` (lines 146 to 162): the thumbnails, labels and download buttons.
- `parts/M.html` proof photos (lines 355 to 362): the `photos` list with `label`, `viewLabel`, `saveLabel` and `src`.
- `parts/M.html` viewer state (lines 426 to 445) and viewer markup (lines 59 to 83).
