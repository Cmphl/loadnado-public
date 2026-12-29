# Website hosting

The [public planner](https://loadnado.com/) and the private UI preview are separate Cloudflare Workers. The default Wrangler configuration in this repository targets **production**, not the preview. The [private beta guide](BETA.md) covers access, the separate deployment configuration and checks before promotion.

## Production feedback

The following settings apply only to the public site. The private preview does not mount the feedback form or accept feedback API requests. Do not copy production feedback credentials into the beta Worker.

The planner previews the proposed issue before sharing anything. By default, **Continue to GitHub**
opens a prefilled draft in the public issue tracker, where the visitor can review and publish it.
No GitHub App credentials are required for this route. Long drafts can be copied and pasted.

Optional direct posting uses `GET` and `POST /api/feedback` on the Cloudflare Worker. When enabled,
**Post public issue** creates an issue in `Cmphl/loadnado-public` without requiring a visitor's
GitHub login. Both routes use the same issue text. There is no email field, and diagnostics are
included only when selected.

1. Create a GitHub App with repository **Issues: Read and write** and install it only on the
   public planner repository. No webhook, OAuth callback, or contents write access is needed.
2. In the production Worker's **Settings → Variables and Secrets**, configure the runtime values
   below. Keep them out of source, browser assets, and Cloudflare build variables.

   | Runtime secret | Value |
   | --- | --- |
   | `FEEDBACK_GITHUB_CLIENT_ID` | Client ID from the GitHub App settings. |
   | `FEEDBACK_GITHUB_INSTALLATION_ID` | Numeric ID of the App installation (in its settings URL). |
   | `FEEDBACK_GITHUB_PRIVATE_KEY` | The App's generated PEM, including its header and footer, with real line breaks. |

3. Deploy using the current `node hosting/build.mjs` and `npx wrangler deploy` settings. At the
   HTTPS site, check that **Review public post** exposes exactly what will be shared and does not
   create an issue. Verify direct delivery using appropriate public test content. Remove the
   runtime credentials to return to the GitHub draft flow.

The endpoint rejects the legacy private format, email fields, and unrecognized diagnostic fields.
The form warns visitors not to share sensitive information, including in the free-text field.
