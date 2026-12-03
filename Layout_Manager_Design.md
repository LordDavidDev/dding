# Layout Manager design

## 1. Why I built it

I've been thinking about what happens to desktop icons when monitors are disconnected, resolutions change, or the usable area changes. A desktop is more than a collection of coordinates: I remember where groups of files are, which icons sit near an edge, and the space I've left between them. I want Adw-DING to preserve that familiar arrangement rather than make me reorganize it every time my desktop changes.

My starting principle is simple: **the positions the user choose matter more than positions calculated to accommodate a temporary change**. I want to restore a familiar configuration when it returns, avoid disturbing unaffected icons, and adapt to unfamiliar surfaces without losing the recognizable arrangement. I don't want a UI for manually defining groups or anchors; the positions themselves should provide the starting information.

By the time I finished, the problem had required far more code and complexity than I had anticipated.

However, the computer executes the layout algorithm in milliseconds, while a person might spend minutes reconstructing a familiar arrangement.

Even if the system contains thousands of lines of code, that is potentially a reasonable tradeoff. The computational cost is small compared with the human effort it can eliminate.

Complexity in the implementation can be worthwhile when it removes complexity from the user's experience.

### 1.5. How the original design evolved

The original proposal explored several ways of preserving spatial relationships rather than merely scaling icon coordinates. **As-Rigid-As-Possible (ARAP) deformation** could preserve the shape of local groups; **constrained stress majorization** could preserve preferred distances; **Variable Placement with Separation Constraints (VPSC)** could prevent overlap; and **spatial partitioning or dynamic graph layout** might help when entire groups must move between monitors. These were alternatives considered, **not algorithms implemented in Adw-DING**. I ultimately chose WebCoLa for continuous, constraint-based refinement and Hungarian assignment for the discrete grid problem, keeping the existing affine mapping and sequential placement.

The original design also needed a different way to remember layouts. **GVfs per-icon position metadata was not enough**: it could not represent multiple monitor-specific profiles and their associated geometry as one coherent arrangement, and updating a layout required separate metadata writes for individual icons. I moved position storage into an application-owned **`layouts.json`** file under `io.github.lorddaviddev.dding`. This lets the Layout Manager keep profiles, icon and widget positions, and geometry together, then write the accepted arrangement rather than every intermediate move. SQLite remains an option only if the data eventually warrants it.

## 2. Profiles and remembered positions

Mutter provides the physical members of each logical monitor, including mirrored groups. I use the desktop folder namespace, each logical monitor's sorted physical identifiers (connector, vendor, product and serial), and logical width and height to construct a deterministic profile key. Sorting avoids depending on GNOME's transient monitor ordering.

The key deliberately excludes monitor X/Y positions, the primary monitor designation, and margins. Different logical resolutions or mirrored/extended membership identify different configurations; runtime indices are never permanent identities.

Profile selection first tries the exact saved key, then uses the existing matcher to find one unambiguous saved configuration. Restoration requires the same namespace, logical dimensions, monitor count and mirrored/extended grouping. Dimensions alone are not enough.

- **Matching meaningful serials:** They identify the same monitor if vendor/product do not conflict. The connector may differ.
- **Serial missing or a placeholder on either side:** The connector must match, with no conflicting vendor/product.
- **Different meaningful serials:** The match is rejected, even on the same connector.

The matched profile becomes active. Settled positions and usable geometry are written back under **its existing key and saved identifiers**. A profile first saved over DP therefore keeps its DP identifier when used over HDMI. Live geometry still reports HDMI. If no unique profile matches, the normal new-profile pipeline runs and saves separately. The JSON format is unchanged.

```mermaid
flowchart TD
    C["Current monitor configuration"] --> E{"Exact saved key?"}
    E -->|Yes| A["Matched profile becomes active<br/>Reuse saved key and identifiers"]
    E -->|No| F["Find saved configurations<br/>Same namespace, monitor count,<br/>grouping and logical dimensions"]
    F --> S{"Serial information?"}
    S -->|"Both meaningful"| M["Serials must match<br/>Connector may differ"]
    S -->|"Missing or placeholder"| K["Connector must match"]
    M --> V["Reject conflicting vendor/product<br/>Require unique monitor correspondence"]
    K --> V
    V --> U{"Exactly one matching profile?"}
    U -->|Yes| A
    U -->|"No or ambiguous"| N["New profile becomes active<br/>Adapt last active layout if available"]
    A --> P["Restore and adapt as needed<br/>Then sequential placement"]
    N --> P
    P --> W["Accept settled positions and geometry<br/>Write to the active profile"]
```

A profile stores **individual icon and widget positions**, monitor-local coordinates, usable geometry and grid facts. It **does not save groups, neighbors, alignments, anchors or empty space** as separate relationships. Those are qualities of the arrangement that the algorithms try to preserve. Full logical dimensions identify the monitor configuration; usable dimensions describe the area inside the margins. Normalized coordinates can be calculated when needed rather than stored alongside local pixels.

A simplified position record looks like this:

```js
{
    key: '<profile key>',
    namespace: 'file:///home/user/Desktop',
    monitors: {
        m0: {
            members: [{connector: 'DP-1', vendor: 'DEL', product: 'X', serial: '123'}],
            width: 1920, height: 1080,
            usableWidth: 1920, usableHeight: 1040,
        },
    },
    placements: {
        icons: {
            'file:///home/user/Desktop/notes.txt': {
                monitor: 'm0', x: 100, y: 50, authority: 'user',
            },
        },
        widgets: {
            '<instanceId>': {
                monitor: 'm0', x: -12, y: 200,
                width: 320, height: 240, authority: 'baseline',
            },
        },
    },
}
```

Here `m0` is a reference *inside this profile*, not a GNOME monitor index. Widget coordinates may be negative. Each placement has an `authority`: `user` for an intentional drag or arrangement command, `baseline` for an initial or imported position. I cannot infer manual intent from old GVfs positions, and simply taking a snapshot must not erase an established user choice. Stacking is presentation, not another persistent set of individual positions.

## 3. How layout adaptation works

I prepare a layout request with the source profile, current geometry, a shared mapping from saved monitor references to current monitors, and the stages selected for this transition. Both icons and widgets use the same monitor correspondence. The `sourceMonitorIndices` getter reuses the selected mapping from profile search; an unseen destination calculates and caches its previous source mapping on first access. Selection establishes `_sourceLayout`; the getter only calculates its mapping when `_destinationMonitorIndices` is null. First startup has no source and starts with an empty Map. Only the selected correspondence is cached in `_destinationMonitorIndices`. Profile selection refreshes it when live monitors change; accepting a new destination clears it for the getter to calculate again. Restoration, capture and adaptation reuse it without repeating physical matching. Matching uses meaningful serials first and other available hardware details, rejects conflicting identities, and requires an unambiguous match. When a match cannot be made, icons can use the preferred desktop; widgets are more conservative about changing monitors.

The implemented pipeline currently uses stage flags (`restorePositions`, `applyAffine`, `applyWebCola`, `applyHungarian`). They are selected once before display mutation. The solvers are **not yet unconditional**.

```mermaid
flowchart TD
    T["Triggering reason<br/>Geometry, read, size or mode change"] --> P
    P["Select stages once<br/>Profile, geometry and preferences"] --> R
    R["Restore positions<br/>When requested"] --> A
    A["Affine mapping<br/>When requested"] --> W
    W["WebCoLa refinement<br/>When requested"] --> H
    H["Hungarian cell assignment<br/>When requested"] --> S
    S["Sequential placement<br/>Final bounds, conflicts and snapping"] --> D
    D["DesktopGrid<br/>Places icons"] --> M
    M["Accept settled layout<br/>Save positions and grid facts"]
```

### Why each algorithm is here

**Affine transformation — geometric coordinate mapping.** Adw-DING already used affine scaling and translation as its baseline response to geometry changes. I still map source-local positions from the old usable area to the new usable area first. This is fast and provides sensible initial positions, but **affine mapping alone was not enough**: it cannot account for crowding, collisions, or assignment to distinct grid cells. [Affine transformation](https://en.wikipedia.org/wiki/Affine_transformation) is a standard mathematical technique rather than a library attributable to one author.

**WebCoLa — constraint-based graph layout and continuous optimization.** [WebCoLa](https://github.com/tgdwyer/WebCola), developed by **Tim Dwyer and collaborators**, uses stress-based layout optimization, separation constraints and overlap avoidance. I apply it **after restoring or mapping positions and before assigning grid cells**, to refine spacing and spatial relationships in continuous coordinates. It is not a grid-assignment algorithm or a physics simulation. Invalid output or solver failure retains the preceding positions, leaving final placement to the existing code. [Project documentation](https://ialab.it.monash.edu/webcola/).

**Hungarian algorithm — combinatorial minimum-cost assignment.** Following continuous refinement, I need to choose distinct grid cells. The rectangular assignment solver minimizes total squared movement between proposed positions and available cells, avoiding the order dependence of purely greedy placement. It runs after WebCoLa in either positioning mode and for selected grid requests. On an overcrowded surface it assigns every cell to a distinct icon, leaving the excess to sequential fallback. The implementation's stated complexity is **O(icons² × candidate cells)**. The method was formulated by **Harold W. Kuhn** in 1955, building on **Dénes Kőnig and Jenő Egerváry**, and was subsequently analyzed by **James Munkres**. [Kuhn's paper](https://doi.org/10.1002/nav.3800020109).

**Sequential placement — greedy final placement and safety net.** The existing code checks bounds, resolves remaining collisions, snaps when required and reserves occupied cells. It remains responsible for a valid desktop even when an earlier solver cannot produce usable output.

### Choosing starting positions

A remembered profile supplies its own saved coordinates. An unseen surface uses the previous or last-settled profile as its source and maps those positions to the new geometry. Enabling grid uses the positions currently displayed, while ordinary drops respect the requested destination. Unconsumed drop destinations are discarded when the profile changes.

```mermaid
flowchart TD
    T["Layout request"] --> Q{"Which starting positions?"}
    Q -->|"Known profile or unstack"| R["Remembered positions<br/>Recover saved arrangement"]
    Q -->|"Unseen surface or changed margins"| A["Source-profile positions<br/>Map to current surface"]
    Q -->|"Enable snap-to-grid"| C["Displayed positions<br/>Snap what the user sees"]
    Q -->|"Ordinary placement or drag"| D["Current positions<br/>And requested drop destination"]
    R --> W
    A --> W
    C --> W
    W["WebCoLa when selected<br/>Refine spatial relationships"] --> H
    H["Hungarian when selected<br/>Assign distinct grid cells"] --> S
    D --> S
    S["Sequential placement<br/>Resolve remaining placement"] --> P
    P["DesktopGrid places icons"] --> M
    M["Accept settled positions<br/>Update profile memory"]
```

The current implementation chooses WebCoLa for unseen surfaces, changed usable areas, changed saved grid counts and icon-size changes. Hungarian follows WebCoLa in both positioning modes. Enabling grid from the current display selects Hungarian without WebCoLa; an exactly compatible snapped restoration may bypass reassignment. These are the existing conditions, not requirements of the mathematical algorithms.

## 4. Different layout situations

I want the same remembered positions to work across presentation modes without mistaking a temporary display arrangement for the user's individual icon positions.

```mermaid
flowchart TD
    A["Layout request<br/>Geometry and preferences"] --> B{"Icon mode"}
    B -->|Normal| C["Selected stages<br/>Restore / affine / WebCoLa / Hungarian"]
    C --> D["Sequential placement"]
    D --> N["Settled individual positions"]
    B -->|Stacked| S["Same selected stages<br/>On individual positions"]
    S --> T["Keep adapted individual positions<br/>For final snapshot"]
    T --> U["Build visible stack presentation"]
    U --> V["Sequential placement<br/>Of visible stacks"]
    B -->|Keep Arranged| F["Sort icons"]
    F --> G["Sequential placement"]
    G --> R["Settled arranged positions"]
    A --> W["Widgets: affine mapping<br/>Attach to current geometry"]
    N --> Z["Wait for icon and widget completion<br/>Accept combined snapshot"]
    T --> Z
    V --> Z
    R --> Z
    W --> Z
    Z --> Q["Positions correspond to current geometry<br/>Do not save stack-display positions as originals"]
```

In **Normal** mode, the selected coordinate stages and sequential placement produce the individual positions that are accepted into memory.

In **Stacked** mode, I adapt the *individual* positions first, retain them for the final snapshot, and separately build and place the visible stacks. I do not save the stack actors' display positions as original icon coordinates or maintain a second unstack undo list. Undropped arrivals can remain positionless until unstacking; explicit drops retain their destinations.

In **Keep Arranged**, icons are sorted and sequentially placed. The settled sorted positions are the remembered layout. Arrange and Clean Up likewise accept their final positions.

**Widgets** share the monitor mapping but use **affine transformation only**; their dimensions stay fixed, and they never pass through WebCoLa or Hungarian. Pinned widgets may retain finite off-grid coordinates, while edit mode can gather them for recovery.

## 5. Implementation and persistence

**LayoutManager** owns profile memory, monitor correspondence, coordinate adaptation, occupancy and placement decisions. **DesktopManager** coordinates lifecycle and requests; **DesktopGrid** places icons; **WidgetManager** applies widget frames. I keep algorithm helpers private rather than making a class for every mathematical stage.

Icon and widget updates are reconciled against the same geometry after both finish. The accepted snapshot contains normal individual positions, adapted stacked-individual positions, or settled arranged positions—not intermediate stack-display coordinates. Explicit moves update their items; ordinary reconciliation establishes baselines for new ones.

`layouts.json` uses the version-2 position format and records monitor-local pixels, usable dimensions, snap-to-grid state, grid counts and the last settled profile per namespace. An unchanged arrangement does not queue a write. Changes use a **500 ms delayed write**, with explicit flushes when necessary; disk writes do not block display.

I have not implemented persistent inferred groups, anchors or cached adaptation graphs. Those were possible extensions in the original proposal, not part of the current position format. If I add them later, they must be optional and must never replace the saved individual positions as the source of truth.

## 6. Limitations and next steps

The pipeline has been exercised with known and unseen profiles, margins, grid toggles, stacking and unstacking, Keep Arranged, and widgets. Automated tests cover stage selection, coordinate results, drop intent, stacked capture, widget reconciliation and restoration. More live testing is needed for monitor removal/reconnection, runtime index changes and repeated transitions between configurations.

 I'm considering simplifying the pipeline by running WebCoLa and Hungarian on every relevant transition rather than maintaining an expanding set of bypass conditions. **That is a proposed change, not current behavior.** Any such change must keep an already-valid remembered layout stable and produce deterministic results.

My goal remains the same: remember the desktop I arranged, preserve its familiar structure when the available space changes, and avoid making me put everything back by hand.

## 7. Further refinement: progressive distortion

The following sections describe the refinement being implemented. They supersede the preceding suggestion to run WebCoLa on every relevant transition and the earlier sections' descriptions of accepting every automatic adaptation.

This investigation started on aorus after icons progressively spread across the desktop as the dock alternated between the left and right edges. Sequential icon-size changes also caused increasingly severe distortion. The journal showed geometry changes selecting affine mapping followed by WebCoLa; the settled result was then accepted into profile memory and became the source of the next adaptation. Widgets, which use affine mapping without WebCoLa, remained comparatively stable.

In one replay of the captured 55-icon arrangement, WebCoLa moved an icon about 178 logical pixels from its affine position. It reached its convergence criterion after 386 iterations, with substantially the same result as at 80 iterations. Removing the neighbor links reduced the maximum movement to about 2.5 pixels for that replay; disabling overlap avoidance while retaining the links still allowed a movement of about 162 pixels. This identifies the neighbor graph as a major contributor in this case. WebCoLa derives graph distances from the links, which may encourage a layout different from the original spatial grouping; the precise contribution of individual constraints has not been proven.

The problem is not that WebCoLa is universally unsuitable. Four-group simulations of screen expansion, landscape-to-portrait and screen reduction show that it can preserve compact groups and separate icons when the available area changes substantially. In particular, a displacement from the affine output is not inherently undesirable: WebCoLa can improve visual grouping even when affine positions have no overlaps. The existing large-geometry-change behavior should be retained while refining small changes.

### Visual simulations

The diagrams show 55 synthetic icons in four corner groups. Colors identify the groups; numbers identify icons within each group. Rectangles are solver footprints, not screenshots of rendered icons. The panels show the reference, affine positions, and affine positions after WebCoLa:

- [Larger desktop: affine and WebCoLa](media/layout-diagnostics/ding-four-groups-expand.png)
- [Landscape to portrait: affine and WebCoLa](media/layout-diagnostics/ding-four-groups-portrait.png)
- [Smaller desktop: affine and WebCoLa](media/layout-diagnostics/ding-four-groups-shrink.png)

Further diagrams compare the captured aorus positions, the four-group arrangement and an introduced existing overlap:

- [Dock transitions](media/layout-diagnostics/simulation-study/dock-transitions.pdf)
- [All ordered icon-size transitions](media/layout-diagnostics/simulation-study/icon-size-transitions.pdf)
- [Screen transitions](media/layout-diagnostics/simulation-study/screen-transitions.pdf)
- [Grid-assignment samples](media/layout-diagnostics/simulation-study/grid-placement-samples.pdf)
- [Hungarian comparison using free-position inputs](media/layout-diagnostics/simulation-study/free-position-hungarian-comparison.pdf)
- [Simulation guide and limitations](media/layout-diagnostics/simulation-study/README.md)

These are offline coordinate and solver simulations, not a complete replay of final GTK placement, widget reservations, persistence or user interaction. The icon-size comparisons hold the source positions fixed; they do not represent separate user-edited layouts for each size. An existing overlap may be intentional. Solver rectangles do not necessarily match visible icon and label bounds.

The free-position comparison also tests WebCoLa alone, WebCoLa followed by Hungarian, and Hungarian alone using the same free-position inputs. Hungarian after WebCoLa tidied the four-group margin example, but it did not consistently stop drift when each result became the next source: the aorus and irregular examples still drifted substantially. Hungarian alone stabilized those particular repeated cycles but moved deliberately irregular positions onto grid cells. Hungarian cleanup is therefore not a replacement for the stable reference. Subsequent live testing supported using it after WebCoLa for size increases and margin adaptations, including free-position mode; see the validation below.

## 8. Reference arrangements and stage selection

Each monitor profile has one saved reference arrangement, shared across icon sizes. Automatic adaptations start from that reference and do not overwrite it. A manual move updates the relevant position; an explicit arrangement can establish a new reference. A new monitor profile is adapted from the previous profile and saved. Returning to a remembered profile starts from its saved arrangement.

`LayoutManager` selects the stages from the request and saved and current geometry before placement; it does not scan transformed icon positions to choose a pipeline.

| Transition | Selected stages |
| --- | --- |
| Compatible saved reference | Restore positions directly. Grid mode may assign cells when needed. |
| Margin change with matching reference grid counts | Affine mapping; skip WebCoLa. |
| Margin change with different or unavailable grid counts | Affine mapping → WebCoLa → Hungarian. |
| Icon-size change away from the compatible reference | WebCoLa → Hungarian; map the usable area first when required. |
| New monitor profile | Affine mapping → WebCoLa → Hungarian; save the resulting profile. |
| Explicit snap to grid | Hungarian assignment as needed. |

Whenever WebCoLa runs, Hungarian follows it in both free-position and grid modes. This can align free-position icons to grid cells and change their visual arrangement. Hungarian minimizes total movement from the WebCoLa output; it cannot recover an original ordering when saved positions are identical. Normal sequential placement applies the results.

If there are more icons than cells, Hungarian assigns a minimum-cost subset to all available cells. Excess icons use the existing fallback and may not be displayed. The assignment does not guarantee preservation of groups or rendered label bounds.

## 9. Validation and remaining checks

On aorus, repeated dock cycles and icon-size changes retained the reference. Manual moves at standard, tiny and large sizes survived subsequent changes. Snap-to-grid tests covered sorting, manual moves, dock cycles and size changes. Four-corner groups and resolution and portrait transitions were visually acceptable in the tested cases. Returning to a compatible reference restored its positions; grid placement could move an icon to a nearby cell. Extension restarts retained saved arrangements.

A live 300% zoom test provided 54 cells for 55 icons. The overcrowded assignment placed 54 without captured footprint overlaps; one could not be shown. Returning to the larger profile restored all 55 positions. The 300% profile saved the 54 displayed icons.

The [55-icon replay diagrams](media/layout-diagnostics/simulation-study/live-55-icon-replay.pdf) compare recorded results with Hungarian proposals. Across the 66-scenario simulation and seven recorded replays, the Hungarian proposals had no approximate footprint overlaps or out-of-bounds icons. These are solver-footprint checks, not proof of final GTK placement or rendered label clearance.

Still to check live under the general WebCoLa → Hungarian rule: a clean size decrease and landscape-to-portrait transition in free-position mode. Two profiles created before the fix were saved with corner pile-ups and may need rearrangement or recreation. Adding and removing icons, multiple monitors, and substantially overcrowded grids also remain useful tests.

## 10. Workflow changes summary

1. Select a remembered profile or adapt from the previous profile for a new destination.
2. Start automatic adaptations from the selected reference; keep that reference unchanged unless the user moves or explicitly arranges icons.
3. Restore a compatible reference directly. For a matching-grid margin change, apply affine mapping alone.
4. For transitions requiring refinement, apply affine mapping when needed, then WebCoLa → Hungarian, followed by normal placement.
5. When cells are insufficient, assign as many icons as cells allow and use the existing fallback for the excess.
6. Save new profiles and deliberate edits; preserve established references during automatic changes.

## 11. Current layout flow

The selector evaluates transition cases in the order shown. The labels describe
stage selection; selected stages are then executed in placement order. A source
is required for affine mapping or WebCoLa. Combined requests retain the effects
specified by the matching case.

```mermaid
flowchart TD
    A[Layout request] --> B{Layout needed?<br/>Requested and not keep-arranged,<br/>unless stacked}
    B -->|No| Z[No coordinate adaptation selected]
    B -->|Yes| C{New destination requiring<br/>source adaptation?}
    C -->|Yes| N[Select affine + WebCoLa]
    C -->|No| D{Icon size changed?}
    D -->|Yes| E{Reference area and grid match,<br/>and monitor/profile unchanged?}
    E -->|Yes| R[Restore reference;<br/>grid assignment if required]
    E -->|No| I[Select WebCoLa;<br/>select affine if margin or<br/>saved-area mapping is needed]
    D -->|No| F{Margins changed on<br/>existing profile?}
    F -->|Yes| G[Select affine]
    G --> H{Reference grid counts changed<br/>or unavailable?}
    H -->|Yes| W[Select WebCoLa]
    H -->|No| V[Skip WebCoLa]
    F -->|No| J{Saved usable area<br/>needs mapping?}
    J -->|Yes| N
    J -->|No| K{Saved area or grid<br/>incompatible?}
    K -->|Yes| W
    K -->|No| L{Explicit snap, or grid mode<br/>with a freeform reference?}
    L -->|Yes| Q[Select Hungarian in grid mode]
    L -->|No| R

    N --> X[Execute selected stages]
    I --> X
    W --> X
    V --> X
    Q --> X
    R --> X
    Z --> X
    X --> Y[Restore if selected → affine if selected]
    Y --> AA{WebCoLa selected?}
    AA -->|Yes| AB[WebCoLa → Hungarian]
    AA -->|No| AC{Hungarian selected<br/>independently?}
    AC -->|Yes| AD[Hungarian]
    AC -->|No| AE[Sequential placement]
    AB --> AF{More icons than cells?}
    AD --> AF
    AF -->|Yes| AG[Assign available cells;<br/>fallback for excess]
    AF -->|No| AE
    AG --> AE
    AE --> AH{Protect existing reference?}
    AH -->|Yes| AI[Skip automatic reference rewrite]
    AH -->|No| AJ[Allow reconciliation to save<br/>new profiles or deliberate edits]
```

**Reference protection** applies when a reference exists, snapping was not
explicitly requested, the mode permits adaptation, and the request selected an
adaptation or reported a margin or icon-size change. It prevents an automatic
rewrite; individual user moves and explicit arrangements can still update the
reference. New profiles have no reference to protect and can be saved.

For a margin change combined with a monitor change or explicit snap, the
selector checks the saved usable area and grid together instead of grid counts
alone. Widgets follow their own affine path and do not pass through the icon
solver.

## 12. Reconciliation and reference updates

After icons and widgets settle, `DesktopManager` captures the desktop and calls
`LayoutManager.reconcileLayout()` to compare it with the active profile's saved
reference. Explicit arrangements, icon drops and widget edits also invoke
reconciliation with the affected identities. Its purpose is to preserve the
user's arrangement across automatic adaptations while recording new items and
deliberate changes. Known positions are not replaced by ordinary observations,
and absent items are not automatically removed. A save is queued when the
remembered state or last-active-profile bookkeeping changes.

| Event | Reference update |
| --- | --- |
| Arrange by name, date, size, type or another sort order | Record the arranged icon positions as intentional edits. |
| Arrange Icons / arrange by position | Record the resulting icon positions as intentional edits. |
| Enable Keep Arranged | Record the sorted icon positions. |
| Explicit arrangement while stacked | The arrangement helper does not rewrite individual icon positions while stacks are active. |
| Manually move or drop icons | Update the affected icons; retain unrelated positions. Edits made in an adapted usable area are mapped back to the reference area. |
| Enable Snap to Grid | Record the snapped positions as an explicit change. |
| Automatic margin or icon-size adaptation on an existing profile | Do not replace established positions solely because of the adaptation. Reconciliation still records new items or deliberate edits. |
| Return to a remembered profile | Start from its saved arrangement; retain known positions unless a separate intentional change applies. |
| First visit to a new profile | Record the resulting initial arrangement as the new reference. |
| Ordinary redraw or refresh | Retain known positions; record newly encountered items when captured. |
| Add or discover an icon | Record its captured position as a baseline without replacing established positions. |
| Remove an icon | Absence does not automatically delete its remembered placement. |
| Intentionally move or resize a widget | Update the affected widget through reconciliation. |
| Automatic widget adaptation | Do not treat the adapted position as an intentional edit. |
| Change the active monitor profile | The last-active-profile record can change even when existing positions do not. |

Explicit icon arrangements respect the special-folder sorting preference.
Widget creation, removal and pinning also update widget state separately from
layout-position reconciliation.
