# Contributing to Ninth Dimension ML

Thanks for helping. Bug reports, ideas, docs fixes and code are all welcome.

## Quick path

1. **Fork** this repo on GitHub and clone your fork.
2. **Branch** from `main`: `git checkout -b fix/short-description`.
3. **Change** what you need. Keep the project's shape:
   - `server.mjs` stays a single file with **no npm dependencies** (Node.js 22+ built-ins only).
   - The page in `public/` is plain HTML, CSS and JavaScript, no build step. ECharts and the fonts are vendored in
     `public/vendor/`; don't add CDN links, so it keeps working offline.
   - The server listens on `127.0.0.1` only. Anything that changes the machine must stay behind a confirmed
     action with a fixed script and fixed arguments.
   - Respect reduced motion, and never show status by colour alone.
4. **Test:** `node tests/test_server.mjs` must pass (needs Node 22+, git, bash and python3). Add a test for new
   endpoints or parsing.
5. **Pull request** against `main`, filling in the template. Say what you tested, and on which OS and GPU if it
   touches the Windows scripts, `nvidia-smi`, WSL or the page layout.

Small, focused pull requests are reviewed fastest. For a large change or a new view, open an issue first so we can
agree on the approach.

## Reporting bugs

Use the **Bug report** issue template. Include your OS, Node.js version, Ollama version, GPU, and the output of
`node server.mjs --check` with any personal paths removed.

## Licence of contributions

This project is dual licensed under MIT OR Apache-2.0. Unless you explicitly state otherwise, any contribution you
intentionally submit for inclusion in this work, as defined in the Apache-2.0 licence, shall be dual licensed as
above, without any additional terms or conditions.

## Conduct

Be kind and specific. Critique code, not people.
