# Hold merges to main during the hourly preview promote window

- Lesson: During a merge run, hold merges to main from about :12 past the hour until the hourly preview promote's Images run passes 'Resolve bake group'.
- Why: images.yml requires the preview SHA to match origin/main when 'Resolve bake group' runs; merging to main in the minutes after a promote (#6804 and #6806 during the 09:17 promote to #6802) fails publish and skips repin-preview.
- Source: #6802, #6804, #6806, coordinator notes, 19 Nov 2026
