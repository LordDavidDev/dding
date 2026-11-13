# Layout Manager design

## Why I wanted to do this

I've been thinking about how desktop icons should behave when the monitor configuration changes. At the moment, placing icons is mostly a matter of finding a suitable position on a grid. That works well enough for a fixed desktop, but it doesn't really account for how people arrange things or remember where they put them.

We tend to remember positions visually. A group of files belongs in the upper-right corner, another group is below it, and some icons are kept together because they are related. We remember the general arrangement, not the exact pixel coordinates. The empty space between groups can be just as important as the groups themselves.

When a monitor is disconnected, a resolution changes, or another monitor is added, I would like Adw-DING to preserve as much of that familiar arrangement as possible. The desktop should still feel like the same desktop, even if the available space is different.

This is not simply a matter of scaling coordinates. Icons have neighbors, groups, alignments, and relationships to screen edges. We need to consider those relationships if we want the result to look natural.

## What I want the Layout Manager to do

The user's manually arranged desktop should be the starting point. Automatic placement should adapt it when necessary, without treating a temporary monitor change as permission to forget the original arrangement.

A few principles I want to follow:

- Give manually chosen positions priority over automatically calculated ones.
- Try to preserve groups, relative ordering, alignments, and useful empty space.
- Keep icons near familiar corners or edges when those appear to be intentional anchors.
- Avoid moving icons that are already in valid positions just because another monitor changed.
- Remember established arrangements so they can be recovered when a monitor configuration returns.
- Keep the original arrangement separate from temporary positions calculated for a different configuration.
- Keep the code understandable and use more expensive calculations only when simpler methods are not sufficient.

I don't want to introduce a user interface for defining icon groups or anchors. Ideally, these can be inferred from how the user has already arranged the desktop.

## Monitor configurations and profiles

The first part of this work is identifying the current monitor configuration reliably. Before we can remember an arrangement, we need to know which configuration it belongs to.

Mutter already tells us which physical monitors belong to each logical monitor. A logical monitor can contain one physical display or several displays in a mirrored configuration. We use that information rather than inventing another monitor identity system.

The Layout Manager constructs a deterministic profile key from:

- The desktop folder namespace.
- Each logical monitor's physical members, identified by connector, vendor, product, and serial.
- The logical width and height associated with each logical monitor.

The physical members within a logical monitor are sorted, and the logical monitor descriptions are sorted as well. This means the key does not depend on the order in which GNOME reports the monitors or on their temporary monitor indices.

The key deliberately does **not** include monitor X/Y positions, the primary monitor designation, or desktop margins. Moving a monitor from left to right, or changing which one is primary, should not create a different profile key. Changing the resolution, the monitor membership, or switching between mirrored and extended displays does change the key.

The Layout Manager keeps monitor configurations and remembered arrangements
indexed by these keys. The file saves configurations and, once captured, their
icon and widget placements so they can be recovered across application restarts.

There are limitations. Some monitors do not report complete identifying information, and a connector can change when the same monitor is connected through a different port. This can lead to an ambiguous identity or a different key. I would rather keep the initial implementation simple than add speculative matching rules or a separate database of monitor identities.

A profile key identifies the displays and their logical sizes, not their arrangement in desktop space. Two displays placed side by side and the same displays stacked vertically therefore share a key. Whether different established arrangements for those cases should be remembered separately is something we still need to decide.

## Remembering the layout

Eventually, a profile should be able to remember an established desktop composition, not just a monitor configuration. By composition I mean the positions of the icons and the relationships between them: groups, neighbors, alignments, anchors, and empty space.

There is an important difference between the position the user chose and a position the Layout Manager calculated because a monitor was temporarily unavailable. We should not overwrite the former with the latter.

When the original configuration returns, exact restoration is one reasonable expectation. But there is another case to consider: the user may have deliberately moved icons while using the smaller or different configuration. Those newer edits should not simply disappear. We will need a way to distinguish manual changes from automatic adaptation and decide how to reconcile them.

I don't think we need to settle that policy before the basic profile machinery is in place.

## How monitor changes should behave

| Change | What I would like to happen |
| --- | --- |
| Resolution or aspect ratio changes | Adapt the arrangement while preserving groups, anchors, and ordering. |
| A monitor is added | Leave existing icons where they are whenever possible. |
| A monitor is removed | Move icons that no longer have a valid place, disturbing the rest as little as possible. |
| Monitors are rearranged | Preserve the arrangement local to each monitor where possible. |
| A previous configuration returns | Recover the established arrangement, taking newer manual edits into account. |
| The primary monitor changes | Do not rearrange existing icons; primary can remain a preference for new icons. |

Moving icons between monitors is a different problem from resizing the space on one monitor. We should not assume that one placement algorithm will handle every case equally well.

## Mathematical approaches I'm considering

I have not selected the final placement algorithms. These are some established mathematical approaches worth investigating. The idea is to solve the spatial arrangement first and then, if necessary, fit the result onto the desktop's discrete grid.

### Affine transformations

For straightforward resolution changes, an affine transformation can scale or translate positions from one rectangle to another. This is simple and fast, and may be enough when the overall shape of the available space has not changed much.

The drawback is that it treats all positions in much the same way. It doesn't understand that some icons form groups or that a particular distance or alignment matters.

### ARAP — As-Rigid-As-Possible deformation

ARAP is used to deform a shape while preserving its local structure as much as possible. Here, we could think of the icon arrangement as a set of points with relationships to nearby points.

When the available desktop changes shape, ARAP could help keep nearby icons together rather than stretching every distance uniformly. It seems particularly interesting for preserving the recognizable shape of groups during substantial changes in aspect ratio.

### Constrained stress majorization

Stress majorization is a graph-layout technique that tries to keep selected distances between points close to their preferred values. We could use it to preserve the relationships between icons, with additional constraints for ordering, anchors, or groups.

It may be useful when we care more about how icons relate to one another than about minimizing the absolute number of pixels each icon moves.

### VPSC — Variable Placement with Separation Constraints

VPSC is an approach for adjusting positions while satisfying separation constraints. In practical terms, it could help move overlapping icons apart while keeping them as close as possible to their preferred positions.

This looks useful as a later stage of layout calculation, after a transformation or group-preserving algorithm has produced approximate target positions.

### Spatial partitioning and graph layout

When a monitor disappears, some icons may need to move to another monitor entirely. That is not just a geometry deformation problem. We need to decide which groups should move, where they belong, and how much of the existing arrangement can remain untouched.

Stable spatial partitioning, region assignment, and dynamic graph-layout methods are possible approaches. I haven't chosen one yet. I would prefer to move coherent groups rather than scatter their icons individually, but the behavior needs to be tested with real arrangements.

### Hungarian algorithm — minimum-cost matching

Once we have calculated preferred positions, the icons may still need to be placed into actual grid cells. The Hungarian algorithm solves an assignment problem: choose which icon goes into which available cell while minimizing a total cost.

The cost could reflect distance from the preferred position, movement away from an anchor, or other penalties. This would let us calculate a continuous arrangement first, then assign icons to valid grid positions without relying only on sequential placement.

These algorithms are candidates, not a commitment to implement all of them. Some may prove unnecessary, and a combination of simpler methods may work better in practice.

## Keeping it responsive

Desktop icon placement should not require continuous computation. Most of the time, nothing changes and the Layout Manager should have almost no work to do.

I would use the simplest path appropriate to the change:

- If the configuration and layout are unchanged, do nothing.
- If a saved arrangement can be restored directly, use it.
- For a simple geometry change, try an affine adjustment and local validity checks.
- For more difficult changes, consider group-preserving deformation, redistribution, and collision resolution.

We can cache inferred relationships, recalculate only the affected areas, and avoid running repeated calculations during a burst of monitor events. Any expensive work should avoid blocking the GTK main thread.

GNOME already handles GPU-composited rendering and animations. I don't see a reason to introduce GPU computation for icon placement unless measurements show that it is actually useful.

## Where the code belongs

I want the responsibilities to remain fairly clear:

- **LayoutManager** owns profiles, remembered arrangements, placement decisions, geometry and occupancy.
- **DesktopGrid** deals with the actual grid, actors, and interaction on the desktop.
- **DesktopManager** coordinates the application lifecycle, file events, and user-facing behavior.

This does not mean we need a separate class for every mathematical step. The boundaries are useful for keeping the code organized, but I would rather avoid unnecessary abstraction.

## Current status and next steps

The refactor is in place. Profiles remember icon and widget positions, and the
existing sequential icon algorithm lives inside LayoutManager. The diagram at
the end shows the current boundaries. Spatial grouping and mathematical
adaptation remain future work.

The next design question is which remembered arrangement to use when there is
no exact match, and how to adapt it. I want to keep developing this
incrementally against real desktop changes, without building abstractions
before we need them.

## Storing icon positions

Icon positions now use layout profiles instead of GVfs metadata. Saving one
arrangement together supports multiple configurations without writing metadata
separately for every icon.

Positions and profiles are stored under the application's own data directory,
`com.desktop.ding`, using the version-2 format described below. SQLite remains
a possible future option if the data or access patterns justify it; there is
no need for a database now.

## How I am thinking of storing the arrangement

I would like to keep the positions easy to find and update, while leaving room
for the spatial information we may calculate later. A map of profiles, with
icons and widgets identified by their existing IDs, seems sufficient. I don't
see a need for binary trees or a database at this stage.

Within a profile, I want to describe each logical monitor once and have its
icons and widgets refer to it. This avoids repeating the monitor information
for every item. The current in-memory capture now looks like this:

```js
{
    key: '<profile key>',
    namespace: 'file:///home/user/Desktop',
    monitors: {
        m0: {
            members: [
                {connector: 'DP-1', vendor: 'DEL', product: 'X', serial: '123'},
            ],
            width: 1920,
            height: 1080,
            usableWidth: 1920,
            usableHeight: 1040,
        },
    },
    placements: {
        icons: {
            'file:///home/user/Desktop/notes.txt': {
                monitor: 'm0', x: 100, y: 50,
            },
        },
        widgets: {
            '<instanceId>': {
                monitor: 'm0', x: -12, y: 200, width: 320, height: 240,
            },
        },
    },
}
```

Here, `m0` is just a reference inside this arrangement. It is not a GNOME
monitor number or a permanent monitor identity, and it may change in another
capture. Mirrored displays share one entry containing all their physical
members. We still cannot distinguish monitors whose identifying information
is identical.

There are two different sizes to remember. The full logical width and height
identify the monitor configuration. The usable width and height describe the
space inside the desktop margins. Icon and widget positions are local to that
space. Their containers are separate but aligned, so the numbers correspond.
Widget width and height describe the widget itself.

I would rather save local pixel positions and the usable dimensions than save
normalized coordinates as well. We can calculate the normalized values when
needed. Pinned windows can have negative local positions, and those should be
kept. Their global window coordinates are converted during capture, without
changing how the windows currently move or save their state.

Profiles are the memory of individual icon positions. Stacking changes only
what is displayed; it does not keep a second list of undo coordinates. Capture
uses profile positions for stacked icons and live positions for explicit moves.
Keep Arranged accepts its settled arrangement, just like Arrange or Clean Up.

An explicit `rememberLayout()` call retains the first arrangement in memory,
with each position marked as a baseline. Repeating it leaves that arrangement
intact. Completed ordinary icon drags and desktop-widget drags now update only
those items in existing layout memory, marking their positions as user-chosen.
Restore retains those edits rather than undoing them. Accepted pinned-window feedback and explicit arrangement commands also
update layout memory. Widgets currently do not resize. Widget settings, permissions and pinning mode remain with widget state rather
than being copied into every profile.

## Remembering why a position matters

I don't think a single reason for the entire profile is enough. Some icons
may have been placed manually, others may be new, and others may have moved
because a monitor disappeared.

When we start accepting positions into layout memory, I would give each item
an `authority` value: `user` for an intentional placement or arrangement
command, and `baseline` for an initial or imported position. We cannot assume
that old GVfs or widget positions were manually chosen, because we no longer
know how they got there.

The operation itself can carry the more detailed reason. We don't need to
save every reason or maintain a history of every move. What matters is that
an automatic adjustment does not erase a position the user established.
Simply capturing the screen cannot tell us that intent.

## Leaving room for the mathematical work

I would also like to save useful calculations so we don't have to repeat all
the work when a familiar surface returns. Inferred groups, anchors, neighbors,
ordering and useful empty space could belong in a separate `derived` section.
Previously calculated layouts for other surfaces could be kept separately as
`adaptations`.

The layout file now uses version 2 for positions. The optional `derived` and
`adaptations` sections below are still future work:

```js
{
    version: 2, // Current position format; derived data below is future work.
    profiles: [
        {
            key: '<profile key>',
            namespace: 'file:///home/user/Desktop',
            monitors: { /* Monitor records shown above. */ },
            placements: {
                icons: {
                    '<uri>': {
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
            derived: {
                sourceFingerprint: '<which arrangement was analysed>',
                algorithm: {name: '...', version: 1, parameters: {}},
                groups: {},
                anchors: {},
                relationships: [],
            },
        },
    ],
    adaptations: { /* Calculated placements for other surfaces. */ },
}
```

Groups and relationships should refer to existing icons and widgets, without
copying their full records. Those references must distinguish an icon from a
widget. The calculated data is optional: losing it must not lose the user's
arrangement.

The important precaution is knowing what a calculation was based on. If the
user moves something while work is running in the background, an old result
must not replace the newer arrangement. We need to check the source before
using or saving the result. We should also record the algorithm, its version
and settings so we know when a saved calculation is still useful.

For an adaptation, that check includes the destination geometry, usable area,
monitor arrangement and any placement settings involved, even when those are
not part of the profile key. Monitor references must be translated when data
from different captures is combined.

Expensive calculations should work on a copy of the input outside GTK's main
thread. Making a function async does not achieve that by itself; a worker or
separate process may be needed later. Accepted results can use our existing
asynchronous save queue. I would save useful results first rather than build
an operation replay system.

## Where the refactor leaves us

LayoutManager owns position memory and layout decisions. DesktopManager
coordinates operations; DesktopGrid and WidgetManager apply their results.
Algorithm helpers are private. Public methods describe operations such as
placement, cleanup, reassignment and restoration.

- Profiles are the only memory of individual positions. Stacking is temporary
  presentation, with no separate undo-coordinate list.
- Drops enter the current profile as user intent when files appear. Undropped
  arrivals remain positionless while stacked and are placed on unstacking.
- Keep Arranged accepts its settled result. Profile changes discard unconsumed
  drop destinations and leave other profiles intact.
- Reconciliation follows applied positions. Identical edits do not copy profiles
  or request saves. Writes are asynchronous, share a 500 ms timer, and explicit
  flushes bypass the delay.

The red circle is the current sequential algorithm. It chooses grid or freeform
placement from the supplied preferences. Calculating, placing and reserving
one icon before the next is part of that algorithm, not a requirement for future
algorithms. Green boxes show the existing transformations. We keep this
working flow; future work focuses on improving those transformations.

```mermaid
flowchart TD
    Start[Startup] --> Read["LayoutManager reads<br/>layouts.json"]
    Start --> Files["Read desktop files<br/>and create windows"]
    Read --> Ready["Wait for startup<br/>readiness"]
    Files --> Ready
    Ready --> Profile["Select current profile<br/>in LayoutManager"]
    Profile --> Icons["Prepare icons for<br/>the display mode"]
    Profile --> WidgetSource["Use valid remembered widget frames<br/>otherwise startup defaults"]
    WidgetSource --> WidgetTransform["Convert widget coordinates<br/>Local frame through normalized values<br/>Pinned globals take precedence"]
    WidgetTransform --> Widgets["WidgetManager<br/>places widgets"]
    Icons --> Transform["Transform icon list<br/>Normalized position mapping<br/>then grid-cell remapping if needed"]
    Transform --> Restore["Apply valid remembered<br/>profile positions over<br/>the mapped positions"]
    Restore --> Sequential((Current sequential<br/>algorithm<br/>grid or freeform))
    Sequential --> Grid["DesktopGrid<br/>places the icon"]
    Grid --> Reserve["LayoutManager<br/>reserves cells"]
    Reserve --> More{More icons?}
    More -->|Yes| Sequential
    More -->|No| Reconcile["Reconcile settled<br/>profile positions"]
    Widgets --> Reconcile
    Reconcile --> Changed{Memory changed?}
    Changed -->|Yes| Save["Queue async write<br/>to layouts.json"]
    Changed -->|No| Done[No save]

    style WidgetTransform fill:#f0fff4,stroke:#2e7d32,stroke-width:4px,color:#111
    style Transform fill:#f0fff4,stroke:#2e7d32,stroke-width:4px,color:#111
    style Sequential fill:#fff0f0,stroke:#d32f2f,stroke-width:4px,color:#111
```

### Changes after startup

```mermaid
flowchart TD
    Files["Files arrive<br/>or return"] --> Read["Read files and record<br/>pending drops"]
    Geometry["Monitor geometry<br/>changes"] --> Profile["Update profile and clear<br/>unconsumed drops if changed"]
    Command["Drag, arrange,<br/>clean up or unstack"] --> Intent["Prepare requested layout<br/>or restore profile positions"]
    Read --> Prepare["Prepare icons for<br/>the current display mode"]
    Profile --> Transform["Transform icon list<br/>Normalized position mapping<br/>then grid-cell remapping if needed"]
    Transform --> Restore["Apply valid remembered<br/>profile positions over<br/>the mapped positions"]
    Restore --> Prepare
    Intent --> Prepare
    Prepare --> Sequential((Current sequential<br/>placement algorithm))
    Sequential --> Grid["DesktopGrid<br/>places the icons"]
    Grid --> Reconcile["Reconcile settled<br/>profile positions"]
    WidgetChange["Widget profile<br/>change"] --> WidgetSource["Use valid remembered widget frames<br/>otherwise retain runtime positions"]
    WidgetSource --> WidgetTransform["Convert widget coordinates<br/>Normalized values to usable area<br/>Pinned globals take precedence"]
    WidgetTransform --> Widgets["WidgetManager<br/>places widgets"]
    WidgetMove["Widget move"] --> Accepted["Accept final<br/>widget position"]
    Accepted --> Reconcile
    Widgets --> Reconcile
    Reconcile --> Changed{Memory changed?}
    Changed -->|Yes| Save["Queue async write<br/>to layouts.json"]
    Changed -->|No| Done[No save]

    style WidgetTransform fill:#f0fff4,stroke:#2e7d32,stroke-width:4px,color:#111
    style Transform fill:#f0fff4,stroke:#2e7d32,stroke-width:4px,color:#111
    style Sequential fill:#fff0f0,stroke:#d32f2f,stroke-width:4px,color:#111
```

### Responsibilities going forward

The goal is to preserve the user's spatial layout when desktop geometry
changes, with profiles providing its memory.

- **Profiles** remember accepted layouts.
- **Transformation algorithms**, shown in green, adapt a known layout to a
  new geometry. They can consider all icons together and reorder their input;
  they do not need to implement sorting, stacking or display.
- **Sort and stack preparation** then applies the current display policy and
  establishes the order needed for placement. Explicit arrangement may
  intentionally replace spatial relationships; ordinary geometry changes
  should preserve them.
- **Sequential placement**, shown in red, remains part of the display pipeline.
  It uses coordinates where supplied, list order where coordinates are cleared,
  and resolves remaining placement conflicts.
- **Reconciliation** remembers the accepted positions, rather than unaccepted
  proposals from a transformation.

Future algorithms improve the green transformation stage, rather than replace
sequential placement. This keeps sorting and stacking working without teaching
each new transformation about them. This is the intended separation; the
diagrams above retain the current execution paths.

The source-selection policy is simple: **adapt the layout the user was just
using when there is no remembered destination to restore.**

- A known target profile restores its remembered positions without adaptation.
- An unseen target uses the current accepted layout as its source. At startup,
  use the last active remembered layout for that desktop namespace instead.
- Without a previous layout, ordinary placement establishes the first layout.
- After placement settles, remember the accepted result in the new profile.

The planned profile definition also distinguishes usable width and height.
Moving an equal-sized dock from left to right keeps the same usable dimensions
and translates the local positions. Moving it from left to bottom, or otherwise
changing the usable dimensions, selects a different profile. Aspect ratio alone
is not enough to distinguish these changes.

Associated extensions using DesktopIconsIntegration do not expose transient
animated intellihide margins to us, so those animations do not require a
separate settling policy here. Source selection and the usable-area profile
definition above describe the intended next changes, not the current behavior.

### Current flow

LayoutManager reads `layouts.json` before the first display. Icons and widgets
share this profile memory; `widgets.json` contains settings, not positions.
Later changes use memory, with asynchronous writes only when remembered data
changes.

For icons, the current flow is **transform, restore, place, reconcile**:

- Map positions to the current surface when needed, using normalized
  coordinates and, in grid mode, remembered rows and columns.
- Apply valid remembered profile positions over the mapped positions.
- Let sequential placement handle snapping, collisions and items without a
  position. DesktopGrid places each icon; LayoutManager reserves its cells
  before continuing to the next.
- Reconcile accepted positions. A new profile remembers its baseline; known
  profiles retain their remembered positions unless an accepted edit changes
  them.

The transforms are `_recomputeWindowPositions` and `_remapIconsToGridCells`.
Arrangement and stacking have their own preparation. Stacks never replace
remembered individual positions with stack-display coordinates. Unstacking
restores profile positions and places previously unknown items.

Widgets select remembered frames first. Otherwise they use runtime normalized
positions, or defaults at startup. WidgetManager converts these to the current
usable area and clamps local placement. Normal pinned display uses finite
stored global coordinates; edit mode gathers widgets for recovery. Final move
reports are accepted directly.

Margin changes currently share a profile. If usable dimensions differ, exact
restoration is skipped and the existing adaptation is used without replacing
remembered positions. Returning to the remembered usable area restores them.
Identity-only profile changes reapply positions without rebuilding windows.

Placement and reconciliation happen synchronously; GTK paints later. Disk
writes do not block the desktop serializer. The second diagram abbreviates the
per-icon loop shown in the first.

### Future focus: transformation

The important next direction is to improve the transformation of the whole
list. We want it to produce a complete arrangement that fits the new surface,
preserves familiar groups and positions, and already satisfies spacing and grid
constraints. Sequential placement could then place those icons without needing
to resolve collisions or change the proposed positions.

The current placement algorithm stays as the working placement and fallback
path. Better transformations can be introduced independently, with the accepted
result becoming the new profile's memory. This is the direction, not a solver
that is implemented yet.

## Direction and progress

The transformation boundary is in place; placement behavior is unchanged.

- WindowManager exposes frozen previous/current geometry through
  `geometryTransition`. Its existing comparison supplies the change facts.
- DesktopManager passes one `layoutRequest` containing `operationFlags` and
  the geometry snapshot for that request. Unrelated requests carry no geometry.
- LayoutManager selects the preferred desktop locally from the primary monitor
  index and user preferences.
- `profileTransition` identifies the source and destination layouts. The last
  settled profile per namespace is saved in `layouts.json` for startup.
- After affine mapping, WebCoLa refines all source-backed icons on each
  destination surface in-process. Only validated output replaces the affine
  positions; rejected output or exceptions leave the fallback intact. Existing
  sequential placement and grid snapping still run afterward.
- Margin changes now adapt the current profile: usable-size changes reflow
  through WebCoLa; origin-only changes translate. Restoration does not replace
  the transformed positions before sequential placement.
- Snap-to-grid transformations now assign WebCoLa positions to distinct cells
  with Hungarian minimum-cost matching before sequential placement. Freeform
  positions skip this step.
- Switching from freeform to grid now reuses Hungarian assignment directly,
  then remembers the settled positions; it does not run WebCoLa.
- Coordinate-to-cell lookup now follows the rendered cell boundaries,
  including remainder pixels, so assigned or restored positions do not drift
  into neighbouring cells through rounded-size lookup.
- Hungarian assignment now has one preparation entry for restored profiles,
  transformed layouts and the grid toggle. Settled icon positions are remembered;
  ordinary placement and explicit sort/stack paths keep sequential handling.
- Requests now select restore, affine, WebCoLa and Hungarian flags once before
  display mutation. Saved grid mode and row/column counts let exact snapped
  restores skip reassignment. Icon-size changes await a direct file-item rebuild
  and draw with their reason; the directory monitor carries no layout flags.
- `_transformLayout` groups the existing transformations in their own section.
  `_remapIconsToGridCells` updates the list;
  `_getGlobalPositionForGridCell` calculates one cell's global position.

For unseen targets, normalized mapping now starts from saved source-local
positions divided by the source usable dimensions. Destination conversion
supplies the new usable size and global origin. Icons without source positions
remain unassigned; the source profile is unchanged. Live grid-cell remapping
still follows where applicable; historical grid reconstruction is not added.

Known targets restore their memory. Better transformations will improve the
proposed positions; sorting, stacking and sequential placement remain the
working display path. Geometry comparison stays in WindowManager, while
profile selection and transformation policy stay in LayoutManager.

### Monitor correspondence during transformation

Match the whole logical group, including all mirrored members. A meaningful
serial is the strongest evidence; a matching connector strengthens it. When
serial information is unavailable, use the connector and any available hardware
fields. Empty or zero serials and common unknown markers provide no evidence.
Conflicting vendor, product or meaningful serial values reject a match.

Accept only a unique best correspondence in both directions. Missing data,
indistinguishable displays or changed mirror groups may remain unresolved;
place their icons through the preferred-desktop fallback instead of claiming an
identity. Resolution and runtime numbering do not affect this comparison.
Profile keys and saved monitor specifications remain unchanged.

### Margin changes

Margin changes use the layout currently on screen as their source, even when
its monitor profile is already remembered. If the usable width or height
changes, affine mapping and WebCoLa reflow the icons before sequential
placement. If only the usable area's origin moves, affine translation is
enough. Old profile positions must not overwrite the transformed positions.
The settled layout updates the existing profile; margins do not create new
profile keys or change the file format.

Known resolution and monitor configurations still restore their remembered
profiles. Unseen configurations use source-layout transformation.

### Placement stages

The triggering request carries the reason for the update. Before removing
icons, `selectLayoutAdaptations()` combines that reason with the selected profile,
current grids and preferences to set the work once:

```js
operationFlags: {
    // Triggering reason: initialRead, redisplay, snapToGrid, iconSizeChanged…
    restorePositions: true,
    applyAffine: false,
    applyWebCola: false,
    applyHungarian: true,
}
```

The pipeline reads these flags in order. No stage selects another stage.

```mermaid
flowchart TD
    T["Triggering reason<br/>Geometry, read, size or mode change"] --> P
    P["Select stage flags once<br/>Profile + geometry + preferences"] --> R
    R["Restore positions<br/>if restorePositions"] --> A
    A["Affine mapping<br/>if applyAffine"] --> W
    W["WebCoLa refinement<br/>if applyWebCola"] --> H
    H["Hungarian cell assignment<br/>if applyHungarian"] --> S
    S["Sequential placement<br/>Final valid placement and snapping"] --> D
    D["DesktopGrid<br/>places icons"] --> M
    M["Reconcile settled layout<br/>Save positions and grid facts"]
    style A stroke:#238636,stroke-width:2px
    style W stroke:#238636,stroke-width:2px
    style S stroke:#d1242f,stroke-width:3px
```

#### Where starting positions come from

```mermaid
flowchart TD
    T["Layout request"] --> Q{"Which starting positions?"}

    Q -->|"Known profile or unstack"| R["Restore remembered positions<br/>Recover the saved arrangement"]
    Q -->|"Unseen surface or changed margins"| A["Read source-profile positions<br/>Affine mapping to current surface"]
    Q -->|"Enable snap-to-grid"| C["Keep displayed positions<br/>Snap what the user sees"]
    Q -->|"Ordinary placement or drag"| D["Keep current positions<br/>and requested drop destination"]

    R --> W
    A --> W
    C --> W
    W["WebCoLa if requested<br/>Refine spatial relationships"] --> H
    H["Hungarian if requested<br/>Assign distinct grid cells"] --> S
    D --> S
    S["Sequential placement<br/>Final valid placement and snapping"] --> P
    P["DesktopGrid places icons"] --> M
    M["Reconcile accepted positions<br/>Update profile memory"]
```

### Mode-aware adaptation and acceptance

```mermaid
flowchart TD
    A["Layout request<br/>Geometry and preferences"] --> B{"Icon mode"}

    B -->|Normal| C["Selected stages<br/>Restore / affine<br/>WebCoLa / Hungarian"]
    C --> D["Sequential placement"]
    D --> N["Settled individual positions"]

    B -->|Stacked| S["Same selected stages<br/>on individual positions"]
    S --> T["Retain adapted individual positions<br/>for the final snapshot"]
    T --> U["Build stack presentation"]
    U --> V["Sequential placement<br/>of visible stack presentation"]

    B -->|Keep Arranged| F["Sort icons"]
    F --> G["Sequential placement"]
    G --> R["Settled arranged positions"]

    A --> W["Widgets: affine mapping<br/>Attach on current geometry"]
    N --> Z["Await icon and widget completion<br/>Accept one combined snapshot"]
    T --> Z
    V --> Z
    R --> Z
    W --> Z
    Z --> Q["Positions match geometry<br/>Stack-display coordinates excluded"]

    classDef adaptation stroke:#2e7d32,stroke-width:3px;
    classDef sequential stroke:#c62828,stroke-width:3px;
    class C,S,W adaptation;
    class D,V,G sequential;
```

Stacked individual positions use the same stage flags as normal placement.
Their coordinate records exist only for the current update's final snapshot;
stack presentation may then overwrite runtime coordinates. Unknown undropped
arrivals remain without individual positions until unstacking. Explicit drops
retain their target positions. Keep Arranged saves the settled sorted result.
Sort and stack construction do not save intermediate layouts. Combined updates
accept current geometry, appropriate icon positions and widgets after both
paths finish. Unstack normally restores this current memory; the existing
selector still handles preference or geometry mismatches.

Remembered positions supply the starting arrangement for restoration.
Adaptation maps source-profile positions instead. Grid toggles and drags
retain the positions the user is currently working with.

Unstacking also prepares a restoration request before changing the display.
Current preferences and saved grid facts select the stages; any adapted
individual positions are remembered after placement. Keep Arranged retains
its sort path.

Returning to a known profile also checks its saved usable dimensions against
the target. If they differ, its own saved positions go through affine mapping
before WebCoLa and grid assignment, even when this update reports no margin
change. This applies on startup and unstacking too. A cell-count-only change
still restores positions before refinement; it does not require affine mapping.
Enabling grid continues to use current displayed positions.

Profiles save `snappedToGrid` and each monitor's
`grid: {columnCount, rowCount}`, alongside the existing usable dimensions.
An exact snapped restore skips Hungarian when those dimensions and counts
match. A saved usable-area or cell-count mismatch requests WebCoLa, followed
by Hungarian in grid mode. Freeform positions restored in grid mode and
enabling grid also request Hungarian. Unseen surfaces request affine and WebCoLa, followed
by Hungarian in grid mode. Resized margins use the same stages; origin-only
changes need translation. Icon-size changes request WebCoLa in both modes,
followed by Hungarian in grid mode. They do not require affine mapping when
the usable area is unchanged.

Calls without a layout request and sort/stack presentation skip adaptation.
Stacked individual positions use the normal selected coordinate stages before
presentation is built. Sequential placement handles new icons, drops, conflicts,
snapping and overflow.
Hungarian minimizes total squared movement to distinct cells per monitor;
overcrowded surfaces retain sequential fallback. The private
[rectangular solver](https://cp-algorithms.com/graph/hungarian-algorithm.html)
takes O(icons² × cells) time.

Settled positions retain their authority and absent items. Icon capture leaves
widget memory untouched until its update; margins save the new usable area
and both kinds together. Profile keys are unchanged.

Widgets use an affine-only path: saved local X/Y scales from the source usable
width/height to the target usable width/height. Widget dimensions stay fixed;
pinned positions may remain outside the usable area. Known profiles supply
their own positions; an unseen destination uses the previous active profile.
Widgets do not use WebCoLa or Hungarian assignment.

DesktopManager prepares icon adaptations and widget affine placements before
display work starts. It awaits both with `Promise.all()` before accepting the
combined snapshot and new usable geometry. Startup follows the same flow;
neither display path replaces the saved source dimensions mid-update.

Saving belongs to the caller after display work completes. The icon draw and
widget attachment methods do not accept snapshots or return layout requests.
Combined changes await icon drawing and widget attachment together, then save
once. Standalone icon updates save after their draw completes. No draw-time
deferral flag is needed.

Request preparation resolves saved monitor references to current monitor indices
once, as `sourceMonitorIndices`. Icon and widget affine mapping share this map.
The resolver lives in the geometry transformation section and combines physical
identity matching with unambiguous exact surface matching. Unmatched icons may
use the preferred desktop; widgets only use an unambiguous single-surface
fallback, preserving their monitor association otherwise. Standalone widget
loading resolves its own correspondence when no prepared request is available.
