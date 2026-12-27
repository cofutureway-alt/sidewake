# Contributing

- Open an issue before a large change, so we can agree on the direction.
- Write code, comments, messages and documentation in English.
- The portal API contract is [team-apps/docs/api.md](team-apps/docs/api.md). Change it first, then
  the code.
- Before a pull request, in `team-apps/`: `npm run check`, `npm test` and `npm run build`. If you
  changed `engine/`: `npm run engine` and `npm run test:engine` in `team-apps/`, then
  `node engine/source.mjs <folder>` in the repository folder and `cargo test --locked` in that folder
  (see [engine/README.md](engine/README.md)). If you changed the Windows app:
  `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` and `cargo test --locked`
  in `team-apps/connector/`, on Windows.
- Never commit secrets or personal data: `.env` files, `account.json`, pairing files, VPN profiles,
  databases or IPA files.
- Say what you tested. Passing tests are not proof that an install works on a real iPhone.
- Report security problems privately, as described in [SECURITY.md](SECURITY.md).
