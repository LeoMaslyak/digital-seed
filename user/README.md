# User Context

This directory holds your personal context files.

Git ignores the whole `user/` folder except this README and any `*.template.md` file, so what you write here is never committed by accident. `bun run seed start` copies the starter templates (kept in `docs/data-room/templates/`) into this folder for you to fill in.

| File | Purpose | Git status |
|------|---------|-----------|
| `USER.md` | Who you are — name, role, timezone | **ignored** (your data) |
| `COMPASS.md` | Direction, values, priorities, decision principles | **ignored** (your data) |
| `GOALS.md` | What you're working toward | **ignored** (your data) |
| `DOMAINS.md` | Projects, responsibilities, work areas, learning areas | **ignored** (your data) |
| `PREFERENCES.md` | How you like to work | **ignored** (your data) |
| `ANTI-GOALS.md` | What you explicitly do not want to optimize for | **ignored** (your data) |
| `MEMORY.md` | Durable facts and lessons your AI should preserve | **ignored** (your data) |

Only this `README.md` is tracked. As an extra check before you push a fork, run `bun run seed privacy-scan`.

The optional setup wizard (`./setup.sh`) can create or update these files. The canonical 15-minute path simply opens them in your editor.

> Tip: start rough. Specific, imperfect context beats polished emptiness.
