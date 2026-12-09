# tkitchen feature map

Journeys live under `../scripts/journeys/`. From the repo root, run `.sh` journeys with `bash` and `.mjs` journeys with `node`.

| Feature                                                              | Spec                     | Journey                                        |
| -------------------------------------------------------------------- | ------------------------ | ---------------------------------------------- |
| [Round and notices with config bases](round-and-notices.md)          | Issue 01                 | `round-and-notices.sh`                         |
| [Automatic base from reflog; needs_base; history](automatic-base.md) | Issue 04                 | `automatic-base.sh`                            |
| [GitHub PR targets via gh](pr-base.md)                               | Issue 05                 | `pr-base.sh`                                   |
| [Round fault tolerance at the CLI](git-failure.md)                   | Issue 06                 | `git-failure.sh`                               |
| [Serve loop and single-instance lock](serve-and-lock.md)             | Issue 07                 | `serve-and-lock.sh`                            |
| [Export for aiNho (tkitchen.export/1)](export.md)                    | Issue 09                 | `export.sh`                                    |
| [Windows sign-in task scripts](sign-in-task.md)                      | Issue 08                 | `sign-in-task.sh`                              |
| [Board page and health route](board.md)                              | kitchen-modules phase 10 | `board.sh`                                     |
| [Waiter board (board and card chat)](waiter-board.md)                | waiter-board ticket 01   | `node …/waiter-board.mjs` + Playwright drive 5 |
| [Plans move by themselves](waiter-board.md#9-plans-move-by-themselves-executable-partial-cli--integration) | waiter-board slice 5 | `node …/plans-move.mjs` (partial CLI + integration) |
