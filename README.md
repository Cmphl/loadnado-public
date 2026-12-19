# Loadnado

Loadnado helps you arrange pallets, crates, and other freight across trailers and containers. Plan in 2D and 3D, check fit and estimated weight distribution, and export a load report.

## Run the planner

Use Node.js 22 or newer and a current browser. The web app needs no installation, build step, account, or database.

    git clone https://github.com/Cmphl/loadnado-public.git
    cd loadnado-public
    node serve.mjs

Open [http://localhost:8080](http://localhost:8080). Enter cargo manually, paste a packing-list table, or import an Excel or CSV file. Review imported dimensions and weights before adding cargo. Use the plan controls to save a portable copy; browser autosaves stay in that browser and origin.

Local planning and spreadsheet import do not send cargo data to a service. Optional AI import uses your own OpenAI API key and sends the selected input when you request it. Load estimates are planning aids, not a substitute for verifying actual equipment, cargo weights, and applicable limits.

## Desktop source and tests

The Electron wrapper is included for development and requires Node.js 22.12 or newer. From the repository root, run `npm ci --prefix desktop` then `npm start --prefix desktop` to run it locally. The Windows packaging command is `npm run dist --prefix desktop`. The desktop packaging toolchain still has upstream audit findings, and no official binary is available yet. Future downloads will be posted to [GitHub Releases](https://github.com/Cmphl/loadnado-public/releases).

Run the core invariants with `node test/run-invariants.mjs`. Individual acceptance checks are in [test/](test/).

## License and feedback

The Loadnado source is licensed under [AGPL-3.0-only](LICENSE). See the [license notice](TERMS.md) and [third-party notices](NOTICE) for attribution and trademark information.

Report bugs or suggest changes in [Issues](https://github.com/Cmphl/loadnado-public/issues). Use synthetic cargo in shared examples. The hosted planner is planned for `loadnado.com`.
