# Private UI beta

The beta is an invitation-only website for comparing interface changes with the
[public planner](https://loadnado.com/). It is not a desktop release or a switch
in **Settings → Beta features**. Those switches enable individual features in
the current browser, independently on each site.

## For testers

1. Get the address and login from the maintainer privately. Open the HTTPS
   address and sign in at the browser prompt. Confirm **BETA** appears in the
   tab title and next to Loadnado. If the browser keeps using an old password,
   close all private windows and start a fresh private session.
2. Use synthetic cargo. Download a baseline plan and make a separate copy for
   each site. Open the copies side by side, preferably in Firefox first, then
   Chromium. Start with the same units, equipment, groups and placement rules.
3. Compare intake, unplaced counts, Auto-pack, undo, trailer switching and
   reports. Reload each tab to check recovery. Record the browser, window size,
   zoom, steps, expected result and actual result.
4. Return observations through the private channel used for the invitation.
   Public feedback is disabled on the preview. Do not post beta screenshots,
   credentials, customer data or private review notes in GitHub issues.

**Browser recovery is separate; files on disk are not.** The two origins do
not share browser autosaves, saved intake profiles or preferences. Import an
exported profile separately if needed. File autosync starts off on beta, but
turning it on or choosing **Save** for a linked file can write to disk. Never
use the original shipment file for testing. **Download copy** makes a separate
file. Optional AI import makes a real external request using the tester's key;
use manual entry or standard spreadsheet import for routine checks.

## For maintainers

The two sites use the same browser-based planning logic and portable plan
format at the baseline revision. Each deploy packages its own snapshot; a
production update does not automatically change beta. There is no shared
shipment database. Beta has a separate Worker, hostname and runtime secret.
It does not proxy production or need production feedback credentials.

### Deploy or update beta

The beta deployment files live in the maintainer's separate beta checkout,
not in the public main branch. Deployments are manual. From that checkout,
with Node.js 22+ and Wrangler authenticated to the correct account:

~~~sh
node --test test/beta-hosting.mjs
node test/run-invariants.mjs
node hosting/build.mjs
npx wrangler@4.176.0 deploy --dry-run --config wrangler.beta.jsonc
npx wrangler@4.176.0 deploy --config wrangler.beta.jsonc
~~~

Stop if a check fails or the target is not the beta Worker. **Do not omit
the config flag**: the default config targets production. The static server
alone does not exercise authentication or inject the BETA label. For a local
check, build as above, put a disposable BETA_PASSWORD in an ignored
.dev.vars file and run the following on loopback:

~~~sh
npx wrangler@4.176.0 dev --local --ip 127.0.0.1 --config wrangler.beta.jsonc
~~~

### Access and rollback

Use a random password of at least 16 characters. Rotate the Worker secret
when access changes, using the interactive prompt rather than a command-line
password. Distribute the new login privately. Never store it in source,
build variables, URLs or screenshots.

~~~sh
npx wrangler@4.176.0 secret put BETA_PASSWORD --config wrangler.beta.jsonc
~~~

- Verify anonymous requests to the homepage, scripts and styles return 401,
  as do old credentials after rotation. A missing or too-short secret denies
  access. Confirm signed-in pages are marked private, no-store and noindex.
- In a fresh profile, check the BETA label, Intake, autosync off and absence
  of public feedback. Check production independently without beta credentials.
- Roll back only the beta Worker to a protected version. Recheck its secret
  and authentication after rollback; do not restore a retired password.
- Promote approved UI changes separately through main. Keep the beta gate,
  configuration and runtime secrets out of the production deployment.
