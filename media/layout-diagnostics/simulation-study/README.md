# Layout simulation diagrams

These diagrams compare synthetic, single-monitor solver inputs and outputs.
The original positions are either a 55-icon four-corner arrangement, the
captured aorus arrangement, or the captured arrangement with an introduced
existing overlap. Colors identify the four synthetic groups only; in aorus
pages they distinguish arbitrary batches, not semantic groups. Numbers are
anonymous identifiers, not filenames.

- `dock-transitions.pdf`: opposite-edge and side-to-bottom changes, plus
  single-edge usable-width reductions of 24, 48, 96, 192 and 384 logical pixels.
- `icon-size-transitions.pdf`: all twelve ordered pairs of tiny, small,
  standard and large, with source positions held fixed. These are individual
  solver replays, not a simulation of each size having its own edited layout.
- `screen-transitions.pdf`: expansion, portrait and smaller landscape.
- `grid-placement-samples.pdf`: selected cases comparing affine positions
  passed directly to Hungarian grid assignment with positions passed through
  WebCoLa and then Hungarian. WebCoLa uses grid-mode footprints. Neither
  comparison includes the subsequent GTK placement stage.
- `free-position-hungarian-comparison.pdf`: the same free-position inputs
  through WebCoLa, WebCoLa then Hungarian, and Hungarian alone, plus repeated
  changes using each preceding result as the next source. The irregular case
  offsets the four-group positions; Hungarian moves them onto grid cells.

Rectangles are WebCola footprint approximations, not rendered images or label
bounds. Screen origins and dock animation, widget reservations, final GTK
placement, persistence and user interaction are not simulated. Top-to-bottom
is represented geometrically by the equal-sized opposite-edge case; it does
not reproduce GNOME Shell's actual panel geometry. Color overlays can obscure
overlap, so refer to the per-panel overlap and bounds counts.

- `live-55-icon-replay.pdf`: seven replays of recorded aorus transitions,
  comparing WebCoLa output, recorded final placement and a Hungarian proposal.
  Numbers are anonymous icon identities within each page. Rectangles represent
  approximate footprints; the Hungarian proposal has not passed through GTK.
  Some source profiles already contained duplicate saved coordinates.
