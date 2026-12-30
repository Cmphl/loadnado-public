# Loadnado

**See what fits before loading starts.** Loadnado is an open-source 2D cargo load planner for freight forwarders, dispatchers, and warehouse teams. Plan across trucks, trailers, and containers, check how much space you're using, and give the loading crew a plan they can follow.

Built by [Victor Szeto](https://www.linkedin.com/in/victor-szeto-162a89260/), a logistics professional with more than seven years of experience in international and domestic logistics and transportation. Shaped by feedback from colleagues in the international shipping community.

**[Open Loadnado](https://loadnado.com/)** · [Run locally](#run-the-planner) · [License](LICENSE) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/Cmphl/loadnado-public/issues)

![Trailer plan in staging](image.png)

## What teams can do with Loadnado

- **Use more of the space they're paying for.** Loadnado automatically calculates floor and cube utilization for each load. Compare arrangements across 12 equipment types, including dry vans, reefers, flatbeds, containers, box trucks, and Sprinter vans. If a better layout lets you consolidate shipments or use a smaller vehicle, it can lower the cost per pallet or cubic foot shipped.
- **Catch fit and weight issues before loading.** Place freight by hand or try auto-pack. Use alignment guides, adjustable snapping, and switchable dimension and weight units. Adjust clearances and allowable pallet overhang, and account for stack-height limits and stacking weight constraints. Review estimated gross weight, axle loads, and weight distribution before dispatch.
- **Spend less time retyping cargo.** Tab through manual fields, paste a structured table, upload an Excel or CSV packing list, or download a ready-made template. Optional AI-assisted parsing can interpret freeform text and uploaded lists with your own OpenAI API key. Review and correct rows before adding them.
- **Keep shipments organized across vehicles.** Use Tier 1 groups and Tier 2 subgroups to keep related cargo together in the plan, even when it is split across vehicles. Customize group colors and textures to distinguish shipments. Rotate pallets and cartons in the loading plane (Z axis); tip eligible cartons onto their end (Y axis) or side. Inspect the result in a rotatable 3D isometric view.
- **Revise and hand off the plan.** Undo and redo individual changes as you compare layouts. Generate printable loading reports, crew loading instructions, per-vehicle and master manifests, and Excel exports so warehouse teams, carriers, and customers can use the plan without opening the app.

## From packing list to loading plan

1. **Import and review.** Start with a packing list or add cargo manually. Check the quantities, dimensions, and weights.
2. **Plan and compare.** Assign cargo to equipment, try another layout, and compare utilization and estimated weights.
3. **Share with the crew.** Save the plan and send the report or manifest that each team needs.

![Packing list review with intake preview](image2.png)

![Showing two layouts with different utilization](image3.png)

![Loading report example](image4.png)

### Custom intake profiles (beta)

Open **File → Settings → Beta features → Custom intake profiles**, then choose **Import profiles** in the cargo intake panel. The **Try an example** button loads a synthetic sample for the selected format type.

- **Table:** paste a table or open a CSV, TSV, or Excel file (first worksheet). Drop field tags on the source headings, or use **Text** to enter mappings such as '"Units" = {qty}'. Headerless tables can use column letters, such as 'A = {qty}'.
- **Text manifest:** build patterns from fixed labels and field tags. For example, type the rules below with weight set to total per cargo line. The first record field supplies the group for each repeated cargo entry.
- **Reuse:** choose **Save profile** to keep the format in this browser. Export and import a profile JSON file to share the format without sharing your shipment sample. Preview and review the cargo before committing. No account or AI key is needed.

~~~text
record "Shipment: {group}"
item "Cargo: {qty} x {dims} | {weight} | {description}"
~~~

~~~text
Shipment: North Pier
Cargo: 4 x 100x80x90 | 200 | Display cases
Cargo: 2 x 120x100x110 | 150 | Rack kits
~~~

After saving a profile, choose it beside **Parse paste** in Intake. The paste goes directly
to cargo review using that profile. Choose **Standard** for ordinary table paste.

### Group tabs (beta)

Turn on **File → Settings → Beta features → Group tabs**. Use **+** beside the Groups panel
to create a blank workspace. Each tab has its own groups, staging, equipment, and placements.
Drag a group handle above or below another group to reorder it, or onto another tab to move it.
You can also use the group’s right-click menu. Unload cargo from trailers or separate a
mixed-group pallet before moving a single group.

Use the tab’s **Edit** pencil to rename or delete it. To delete a tab, choose whether to remove
its shipments or move them with their equipment and placements to another tab. Group reordering,
transfers, and deletions can be undone in History. Save keeps all tabs; older versions without
tab support cannot open tabbed files. Turning off the beta does not hide saved tabs.

## Auto-pack options

In the trailer workspace, add cargo to staging and select **Auto-pack…** to propose a layout. You can review the results, move pieces by hand, or undo the entire pack as one step.

- **Where to pack:** Use the active trailer, all existing trailers, or **All + auto-add** to create more equipment from the types you select.
- **What to pack:** Choose cargo groups. Keep groups whole, or let them split across trailers when that fills the available space better. Packing loose cartons is optional.
- **How to fill:** Fill earlier trailers first, or distribute cargo more evenly. Set a cube fill ceiling per trailer.
- **How to arrange:** Choose **Compact**, **Concentrate to nose**, or **Balance CoG**. You can also favor larger pieces at the nose or tail, add spacing between pallets, and keep the no-crush rule on. Review estimated weights and actual equipment limits before using the result. The weight-cap override is available for deliberate exceptions, not a compliance check.

In the pallet workspace, **Auto-pack** builds pallets from staged cartons. Choose the pallet type and groups, set the total pallet height and carton spacing, and decide whether to add more pallets. The stack preview shows how spreading cartons across pallets can change the load height.

## Private UI beta

The [public planner](https://loadnado.com/) is the normal place to work. Invited testers can compare it with a password-protected preview in a separate tab. The preview has a **BETA** label, separate browser recovery and file autosync off by default. Use a copy of a synthetic plan: an explicit **Save** can still update a linked file.

The preview is separate from **File → Settings → Beta features**. You do not need a preview login to try Custom intake profiles in the public planner. See the [beta testing guide](hosting/BETA.md) for access, side-by-side testing and private feedback.

## Run the planner

The browser app needs Node.js 22 or newer and a current browser. There is no app install, build step, account, or database.

```sh
git clone https://github.com/Cmphl/loadnado-public.git
cd loadnado-public
node serve.mjs
```

Open [http://localhost:8080](http://localhost:8080).

## FAQ

**Does cargo data leave my browser?** Manual planning and standard spreadsheet import run locally. If you opt into AI import, the selected input goes directly to OpenAI using your API key.

**Can I save changes to the same file?** Open the planner directly in a current Chrome or Edge tab, choose **Open**, and allow editing when the browser asks. When the file is linked, **Save** writes back to it and Auto-sync can keep it updated. If the browser opens a copy instead, the toolbar shows **Download copy** (or **Save As…** where available). That does not change the original file.

**How do I move a plan to another browser or computer?** Save a portable plan file and open it on the other device. Autosaves stay in the browser and site origin where you made them.

**Can I use the weight figures to certify a load?** No. Fit and weight estimates are planning aids. Verify actual cargo, equipment, and applicable limits before loading or dispatch.

## Desktop source and tests

The Electron wrapper is included for development and requires Node.js 22.12 or newer. From the repository root, run `npm ci --prefix desktop` and then `npm start --prefix desktop`. The Windows packaging command is `npm run dist --prefix desktop`. The packaging toolchain still has upstream audit findings, and no official binary is available yet. Future downloads will be posted to [GitHub Releases](https://github.com/Cmphl/loadnado-public/releases).

Run the core invariants with `node test/run-invariants.mjs`. See [test/](test/) for individual acceptance checks.

## License and feedback

Loadnado is licensed under [AGPL-3.0-only](LICENSE). See the [license notice](TERMS.md) and [third-party notices](NOTICE) for attribution and trademark information.

Use **Feedback** in the public planner to preview a report for the public tracker, or report directly in [GitHub Issues](https://github.com/Cmphl/loadnado-public/issues). Feedback is public. If you include a sample plan or screenshot, use synthetic cargo and shipment details.
