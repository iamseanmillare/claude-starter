# taste-skill

Vendored from https://github.com/Leonxlnx/taste-skill, release v2.6.0 (tag commit 7de35f0ae302b709f3d3e402d637288bd0298632), by Leonxlnx, MIT (see LICENSE). Keep this credit.

This is the release's compact package, not the repo: `design-taste-frontend-2.6.0.zip` (sha256 9b7262eb51a2d6c08e924ccf037743f3dc72870dd9405ddf4d73c56a29e67c02) and `taste-copywriting-2.6.0.zip` (sha256 081505d5e1c5bb857eac67c296eed40bfe8b5030c119eb61905526730e01ba92), unzipped unchanged into `skills/`. The compact package leaves out the repo's 2.5 kit, asset library and the Stop hook that runs `gate.mjs` after every turn.

Skills: `/taste-skill:design-taste-frontend` (design and build a new site or dashboard) and `/taste-skill:taste-copywriting` (interface copy).

The scripts need Node 22+. `look.mjs` and the fitting scripts need Chrome, Edge or Chromium. They find an installed one on their own. The scripts write into the project's `.taste-skill/` folder and serve it only on 127.0.0.1.

To update: download the new release's compact ZIPs and SHA256SUMS.txt, check the sums, read the diff against this folder, unzip over `skills/`, and change the release, commit and sums above.
