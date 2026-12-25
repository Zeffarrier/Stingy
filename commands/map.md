---
description: Creates or rebuilds STINGY.md, the project's "feature → files" map
---

Create or rebuild `STINGY.md` at the project root. Explore the project before writing it.

Exact format:

```markdown
# Where everything is

Starting point; if it is not enough, search the rest.

- **feature name**: path/file.ext, path/folder/
- **shared**: path/file.ext
- **ignore**: path/folder/
```

Rules:

- Group by user-facing feature, not by technical layer.
- One line per feature, with paths relative to the root separated by commas. A path ending in `/` covers the whole folder.
- Between 10 and 15 lines and at most about 3000 characters.
- A file can be in several features.
- Include only files that need to be touched when changing that feature.
- Put cross-cutting files in the `shared` line.
- The `ignore` line is optional: it only serves to stop the plugin from reporting new files in those paths. It is not given to Claude, and it does not mean those files should not be read or updated.
- Do not add other instructions or descriptions.
- When you finish, check that all paths exist.
