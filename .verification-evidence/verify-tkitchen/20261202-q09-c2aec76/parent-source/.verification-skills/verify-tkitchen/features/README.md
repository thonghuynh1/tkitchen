# tkitchen feature map

Each feature has one journey under `../scripts/journeys/`. Run it from the repo root with `bash .verification-skills/verify-tkitchen/scripts/journeys/<journey>`.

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
