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

- **LayoutManager** handles configuration profiles, remembered arrangements, and eventually the decisions about where icons should go.
- **DesktopGrid** deals with the actual grid, actors, and interaction on the desktop.
- **DesktopManager** coordinates the application lifecycle, file events, and user-facing behavior.

This does not mean we need a separate class for every mathematical step. The boundaries are useful for keeping the code organized, but I would rather avoid unnecessary abstraction.

## Current status and next steps

The configuration-key machinery is the foundation. The Layout Manager can describe a monitor configuration using Mutter's logical monitor grouping and physical monitor specifications, independent of enumeration order. The profile registry can save and retrieve those configurations persistently.

The current icon placement behavior is still based on the existing grid-placement machinery. We have not implemented profile-based icon capture, restoration, group inference, or any of the candidate mathematical solvers.

The next larger piece of work will be deciding how to represent an established arrangement, how to distinguish manual positions from automatic ones, and when an arrangement deserves its own saved profile. Only after that should we start changing placement behavior.

I would like to develop this incrementally, test it against actual monitor changes, and keep what works. The goal is not to build a complicated general-purpose layout engine. It is to make the desktop behave in a way that respects how people actually organize and remember it.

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

The version-2 writer now saves the monitor table and accepted positions. The
reader also accepts version-1 monitor configurations without inventing position
data. Mathematical metadata remains future work.

## Trying restoration in memory

There is now one explicit `DesktopManager.restoreLayout()` operation for icons
and widgets together. It resolves the remembered monitors and applies the
positions in one serialized desktop update. It does not run automatically when
margins or monitors change, and it does not save the remembered arrangement.

Restoration first applies the original individual positions, then reapplies
the current display mode. Unstacking reads the current profile again.
Keep Arranged reapplies the current sorting policy and remembers its result;
stacking never replaces individual positions with its display positions.

For now, restoration refuses unresolved monitors and changed usable dimensions.
New icons use ordinary placement after remembered positions are occupied.
Deleted items are not recreated.
Widget settings and pinning mode remain unchanged.

## Reconciling a settled desktop read

I want the remembered layout to follow the result of placement, rather than
be rebuilt for each coordinate write. Icon reads now reconcile once positions
have been assigned, before waiting for thumbnails or painting. The first read
establishes a baseline. Later reads add newly placed items, retain missing ones
for undo or reconnection, and leave known positions and their authority intact.
Completed intentional moves use the same merge, naming only the changed items.
An unchanged read does not replace the remembered object or queue a disk save.

Ordinary reads now start known icons from remembered positions, translated to
the current surface. This updates their in-memory coordinates before the
existing placement algorithm runs, without rewriting profile memory. Pending
drop destinations take precedence; unknown items keep the existing placement
path. Unresolved monitors or changed usable areas are not forced into exact
restoration, and geometry transitions keep their current adaptation behavior.

Drop and undo destinations use the pending-placement map. Once placement
settles, reconciliation saves established positions in the layout file.

Pending placement now carries a small reason until the settled read is
reconciled. An incoming drop or copy has an explicit user destination; a file
returning through undo recovers its existing position and authority. Native
incoming destinations enter the current profile when the item appears, then
the pending destination is consumed. On individual placement, reconciliation
accepts the settled coordinates and clears the pending reason. While stacked,
the requested position stays in the profile until individual placement.

Widget loading and attachment now reconcile after their asynchronous work
finishes. Creation establishes a baseline at the final frame, or user authority
when an explicit X/Y destination was supplied. Removal leaves its old record
dormant; it cannot recreate a deleted instance. Pin/unpin also reconciles, but
changing presentation alone does not establish a new user position. Existing
widget state saving continues separately.

Pinned widgets now use their existing position-feedback path. Once WidgetManager
accepts a changed frame and saves widget state, it reconciles that widget into
layout memory. Duplicate positions, missing surfaces and suppressed updates do
not establish new authority. The existing window controller already suppresses
DING-requested moves; no extra Shell signals or actions are introduced.

For pinned widgets, I consider the accepted position established whether the
user or compositor moved the window. These records use `authority: 'established'`
rather than claiming manual intent. Position feedback can arrive throughout a
move; the latest accepted position wins. Explicit drags still use `user`, and
initial automatic placement uses `baseline`. Our own suppressed temporary
adaptations must not replace the remembered arrangement.

Explicit sorting, Clean Up and enabling Keep Arranged now accept their settled
positions as a user-established arrangement. They update the underlying
in-memory coordinates too, so a later read or stack operation starts there.
Special icons remain exempt when the sorting policy excludes them. Sorting a
stacked view still changes its presentation without replacing the individual
original positions. Keep Arranged also accepts automatic reapplication into
the current profile, leaving other profiles untouched.

The secondary-monitor option selects the preferred destination for new icons
without a position and the starting monitor for explicit Arrange/Clean Up.
Toggling it leaves existing icons in place. Known or returning icons recover
their remembered positions, and explicit drops keep their chosen destinations.
Refreshes retain an icon's existing monitor while it is available; fallback
uses the preferred monitor when necessary. This preference does not create a
second profile or change the disk representation.

When an explicit drop appears, its requested position is recorded in the
current profile as user intent, then the pending destination is consumed.
Two files may request the same point; placement handles occupancy later.
Stacking does not change those remembered positions.

New files arriving without a drop destination stay positionless while stacked.
On unstack, current-profile positions are restored first, then the existing
algorithm places unknown icons. Reconciliation records the settled results.
There is no separate stack-coordinate transformation or undo list. The complete
file list remains available behind the stack markers.

A profile change clears any unconsumed drop destinations, including queued
arrivals. Recorded positions remain in their original profile. Returning to that
profile restores its positions; unknown icons are assigned normally on unstack.
Margin changes still use the existing usable-area checks and do not create a
new profile or overwrite remembered layouts with intermediate adaptations.

## Reading and writing layout memory

LayoutManager starts reading `layouts.json` in its constructor. Startup waits
for that read and window creation before the first icon placement. Widgets
also wait and receive their remembered frames before being attached.

Version 2 saves the remembered arrangement shown above: monitor descriptions,
usable dimensions, icon and widget positions, and each position's authority.
Configurations observed without a captured arrangement have monitor records
but no placements yet. Version 1 configurations can still be read; we do not
invent positions for them or add a GVfs migration path.

Settled reconciliation queues the existing asynchronous writer. Known positions
are applied first, new items use ordinary placement, and missing entries remain
remembered for returning files or undo. New stacked files stay deferred until
unstacking. Temporary adaptations of known items do not replace their memory.

Missing files mean first use. Invalid or unreadable layout files are reported,
then startup continues with fresh layout memory and saving remains enabled.
Writes run outside the desktop serializer and retain later edits while a write
is in progress. Pruning missing entries and refining rename handling can follow
later. GVfs icon-position storage and widget-state position fields have now
been removed. Layout profiles own both icon and widget frames.

Icon placement no longer takes `PRESERVE`, `OVERWRITE` or `ASSIGN` storage
modes. The grid updates runtime coordinates; layout reconciliation decides
which positions become remembered. The current algorithm chooses corner
traversal for unpositioned icons and nearest-cell search for known positions
or drop destinations. DesktopGrid receives no search-policy flag. Stack
originals remain separate from their temporary displayed positions.

Generic metadata-writing helpers remain available for non-position attributes
and possible near-term use. Old position attributes are left on existing files
but are neither read nor written by Adw-DING.

Widget settings use version 5. `widgets.json` retains instance identities,
configuration, permissions, chrome and pinning mode. Position, monitor and
size come from layout profiles, not this settings file. Old frame fields are
removed when earlier widget settings are loaded; no positions are imported.

Widget settings loads wait for layout memory. Known widgets use their profile
frames, including off-grid pinned positions. A new widget without a remembered
frame uses its descriptor size and the preferred desktop. Later settings
reloads cannot restore old positions from `widgets.json`. Moving or clamping
widgets no longer queues a settings-file write; settled placement still uses
layout reconciliation.

## Separating calculation from display

LayoutManager now calculates a single icon's cell and frame before passing the
result to DesktopGrid. Grid/freeform choices and volume traversal use placement
preferences supplied by DesktopManager. Exact restoration uses the same frame
application method without snapping or clamping.

DesktopGrid applies coordinates and updates actor records. LayoutManager
reserves cells after each application, before calculating the next icon. The
renderer no longer calls back to reserve cells. Hit testing reads the same
occupancy map; there is no second copy. Monitor selection checks occupancy
directly in LayoutManager. DesktopGrid owns its destruction guard and reports
whether it applied a frame; rejected frames do not reserve cells. Removed grids
leave LayoutManager's geometry and occupancy maps.

Returning a whole placement result remains a later step.

## Current positioning flow

Reads and writes are asynchronous. Placement is synchronous: each icon is
calculated, applied and reserved before the next one. Reconciliation reads the
applied coordinates; it does not wait for GTK to paint.

```mermaid
flowchart TD
    A[Startup] --> B[Read layouts.json asynchronously]
    A --> C[Read desktop files asynchronously]
    A --> D[Create desktop windows]
    B --> E[Wait for startup readiness]
    C --> E
    D --> E
    E --> F[Select current profile]
    F --> G[Record and consume pending drop destinations]
    G --> H[Apply remembered positions where applicable]
    H --> I{Display mode}
    I -->|Ordinary| J[Sequential placement]
    I -->|Keep Arranged| K[Sort and reassign icons]
    K --> J
    I -->|Stacked| L[Group files and create stack markers]
    L --> J
    J --> M[Calculate one icon position]
    M --> N[Apply coordinates and attach actor]
    N --> O[Reserve occupied cells]
    O -->|Next icon| M
    O -->|Finished| P[Reconcile profile memory]
    P --> Q[GTK paints the display]
    P --> R[Queue asynchronous layouts.json write]
```

Ordinary reconciliation remembers new positions and accepts settled drops.
Keep Arranged accepts the resulting arrangement. Stacking preserves individual
profile positions and excludes stack-display coordinates; undropped arrivals
remain positionless until unstacking.

```mermaid
flowchart TD
    A[Desktop change] --> B{What changed?}
    B -->|Files arrive or return| C[Read updated file list]
    C --> D[Record pending drops in current profile]
    D --> E[Place using current display mode]
    E --> F[Reconcile settled positions]
    B -->|Drag icons| G[Place moved icons synchronously]
    G --> H[Reconcile those icons as user edits]
    B -->|Arrange or Clean Up| I[Order and reassign icons]
    I --> J[Remember resulting arrangement]
    B -->|Unstack| K[Remove markers and recover individual files]
    K --> L[Clear temporary display coordinates]
    L --> M[Apply current-profile positions]
    M --> N[Place known and unknown icons sequentially]
    N --> F
    B -->|Monitor geometry| O[Update profile key and desktop geometry]
    O --> P{Profile changed?}
    P -->|Yes| Q[Discard unconsumed pending drops]
    P -->|No| R[Retain pending intent]
    Q --> E
    R --> E
    F --> S[Queue asynchronous JSON write]
    H --> S
    J --> S
```

Monitor changes select the destination profile, but ordinary geometry-transition
placement still follows the existing adaptation path. Unstacking explicitly
reads the current profile. There is no separate stack undo list to transform.
The paint and write branches show separate consequences of placement, not a
promise that either finishes before the other.
