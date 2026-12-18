# Contributing

Thanks for helping. Small, focused pull requests are easiest to review.

1. `pnpm install`, then `pnpm dev` for the engine and `pnpm test` for the tests.
2. Add or update a test for any change in behaviour. The suite must pass on Windows, macOS and Linux (CI runs all three).
3. Keep the engine local-first: nothing should listen beyond localhost or send data anywhere without the person asking for it.
4. Describe what changed and why in the pull request.

Questions and ideas are welcome in Discussions.
