---
name: ui-ux-pro-max
description: Look up design references for unresolved Mapcreator visual or accessibility decisions when the existing design system is insufficient.
---

# Mapcreator design references

Use the editor's existing controls, typography, map layers and interaction patterns for feature work. Check the project design notes and nearby components first. A local bug fix or a new panel using established patterns needs no new design system.

For an open question, query the bundled database from the repository root. Examples include keyboard interaction, contrast, chart selection and palette alternatives.

```powershell
py -3 .codex/skills/ui-ux-pro-max/scripts/search.py "keyboard navigation" --domain ux
py -3 .codex/skills/ui-ux-pro-max/scripts/search.py --help
```

Reserve `--design-system` for a deliberate new visual direction. Check the result in the actual editor, including its effect on map space, focus, readability and relevant viewport sizes.
