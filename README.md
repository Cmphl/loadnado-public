# Loadnado

**See what fits before loading starts.** Loadnado is an open-source 2D cargo load planner for freight forwarders, dispatchers, and warehouse teams. Plan across trucks, trailers, and containers, check how much space you're using, and give the loading crew a plan they can follow.

Built by a logistics professional with more than seven years of experience in international and domestic logistics and transportation, and shaped by feedback from colleagues in the international shipping community.

[Run the planner locally](#run-the-planner) · [License](LICENSE) · [Report an issue](https://github.com/Cmphl/loadnado-public/issues)

> **Screenshot placeholder · Planning workspace:** Show a partially loaded trailer in 2D, with some cargo still in staging. Keep the floor and cube utilization readouts visible so readers can see what changes as cargo is placed.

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

> **Screenshot placeholder · Intake review:** Show a synthetic Excel or CSV packing list in the review panel, with column mapping, units, and editable quantities visible.

> **Screenshot placeholder · Layout comparison:** Show two layouts for the same synthetic shipment. Include the actual equipment and floor/cube measurements shown by the app so readers can see what changed.

> **Screenshot placeholder · 3D and loading report:** Show the final isometric view next to its printable crew report. Use matching group colors and labels so a reader can trace each shipment from the plan to the loading instructions.

## Run the planner

The browser app needs Node.js 22 or newer and a current browser. There is no app install, build step, account, or database.

```sh
git clone https://github.com/Cmphl/loadnado-public.git
cd loadnado-public
node serve.mjs
```

Open [http://localhost:8080](http://localhost:8080).

**loadnado.com coming soon.**

## FAQ

**Does cargo data leave my browser?** Manual planning and standard spreadsheet import run locally. If you opt into AI import, the selected input goes directly to OpenAI using your API key.

**How do I move a plan to another browser or computer?** Save a portable plan file and open it on the other device. Autosaves stay in the browser and site origin where you made them.

**Can I use the weight figures to certify a load?** No. Fit and weight estimates are planning aids. Verify actual cargo, equipment, and applicable limits before loading or dispatch.

## Desktop source and tests

The Electron wrapper is included for development and requires Node.js 22.12 or newer. From the repository root, run `npm ci --prefix desktop` and then `npm start --prefix desktop`. The Windows packaging command is `npm run dist --prefix desktop`. The packaging toolchain still has upstream audit findings, and no official binary is available yet. Future downloads will be posted to [GitHub Releases](https://github.com/Cmphl/loadnado-public/releases).

Run the core invariants with `node test/run-invariants.mjs`. See [test/](test/) for individual acceptance checks.

## License and feedback

Loadnado is licensed under [AGPL-3.0-only](LICENSE). See the [license notice](TERMS.md) and [third-party notices](NOTICE) for attribution and trademark information.

Report bugs or suggest improvements in [GitHub Issues](https://github.com/Cmphl/loadnado-public/issues). If you include a sample plan or screenshot, use synthetic cargo and shipment details.
