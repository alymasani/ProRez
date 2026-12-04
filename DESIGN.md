# ProRez Design System (`DESIGN.md`)

**Version:** 2.0 — Precision Editorial Studio
**Last updated:** 2026-12-04
**Stack:** Next.js 16 (App Router), React 19, Tailwind CSS v4 (`@theme inline`), Radix UI, Lucide Icons

---

## 1. Brand Personality & Design Philosophy

ProRez is a daily-use personal career intelligence platform and document studio built for Canadian software engineers. Its visual language — **Precision Editorial Studio** — deliberately combines:

- **Attio & Stripe's career intelligence clarity:** crisp warm-alabaster light canvas, high-contrast architectural ink, tabular numbers (`tabular-nums`), hairline-divided telemetry strips, and CRM-grade pipeline tables.
- **Linear's engineered restraint:** ultra-clean 1px borders, disciplined dark-mode luminance hierarchy, tight negative heading tracking, fast subtle transitions, and zero decorative clutter.
- **Figma & Reactive Resume's drafting-studio ergonomics:** a tactile matte drafting-board canvas behind crisp white 8.5×11" print sheets, compact inspector accordions, floating document toolbars, and clear visual separation between application chrome and printed document output.

### Non-Negotiable Principles
1. **Signal over decoration:** No gratuitous purple gradients, glassmorphism blur layers, glowing borders, or marketing fluff inside application views.
2. **Real data only:** Every metric, score, ring, progress bar, and status indicator reflects live backend or fixture state.
3. **Calm density:** Tight enough to scan 20+ postings, 387 career sources, or a full 3-pane résumé studio without fatigue; spacious enough to breathe.
4. **Print fidelity untouched:** Application chrome elevates the drafting experience while `lib/studio/render.ts` document HTML/PDF/DOCX output stays byte-for-byte compatible.

---

## 2. Colour System (OKLCH Tokens)

All colours are defined centrally in `apps/web/app/globals.css` as CSS custom properties and exposed via Tailwind v4 `@theme inline`. Components must use semantic tokens (`bg-background`, `bg-card`, `bg-surface-subtle`, `text-primary`, `border-border`, semantic status classes) rather than ad-hoc hex/Tailwind palette values.

### Light Theme ("Warm Alabaster & Architectural Ink")

| Token | Value (OKLCH) | Approx Hex | Usage |
|---|---|---|---|
| `--background` | `oklch(0.982 0.004 80)` | `#F9F8F5` | Primary page canvas |
| `--foreground` | `oklch(0.185 0.012 250)` | `#14171D` | Primary body & heading ink |
| `--card` | `oklch(1 0 0)` | `#FFFFFF` | Primary elevated panels, cards, tables |
| `--card-foreground` | `oklch(0.185 0.012 250)` | `#14171D` | Card primary ink |
| `--surface-subtle` | `oklch(0.968 0.005 80)` | `#F4F3EF` | Recessed wells, table headers, subtle strips |
| `--canvas` | `oklch(0.922 0.006 80)` | `#E7E5DF` | Document preview drafting-board backdrop |
| `--popover` | `oklch(1 0 0)` | `#FFFFFF` | Dialogs, dropdown menus, sheets |
| `--primary` | `oklch(0.47 0.105 172)` | `#0F6B5B` | Signature Northstar Teal — primary CTAs, active markers, focus |
| `--primary-foreground` | `oklch(0.985 0.005 172)` | `#F5FCFA` | Ink on primary buttons (`> 6.2:1` contrast) |
| `--secondary` | `oklch(0.955 0.006 80)` | `#EFEEE9` | Secondary controls & chips |
| `--secondary-foreground` | `oklch(0.24 0.014 250)` | `#22262E` | Secondary control ink |
| `--muted` | `oklch(0.955 0.005 80)` | `#F0EFEA` | Muted fills, skeleton tracks, meter tracks |
| `--muted-foreground` | `oklch(0.47 0.014 250)` | `#59606D` | Metadata, captions, helper copy (`>= 5.7:1` on white) |
| `--accent` | `oklch(0.945 0.018 172)` | `#E4F2EE` | Soft teal hover/selection wash |
| `--accent-foreground` | `oklch(0.32 0.075 172)` | `#0E4D42` | Ink on soft teal wash |
| `--destructive` | `oklch(0.54 0.195 22)` | `#C22D3C` | Destructive actions & errors |
| `--destructive-foreground` | `oklch(0.985 0.005 22)` | `#FFF7F8` | Ink on destructive controls |
| `--border` | `oklch(0.902 0.007 80)` | `#E1DFD9` | Hairline architectural panel borders |
| `--input` | `oklch(0.865 0.008 80)` | `#D5D3CC` | Form field borders |
| `--ring` | `oklch(0.52 0.11 172)` | `#167B69` | Keyboard focus ring |
| `--sidebar` | `oklch(0.962 0.005 80)` | `#F2F1EC` | Navigation rail surface |
| `--sidebar-foreground` | `oklch(0.30 0.014 250)` | `#313640` | Sidebar link ink |
| `--sidebar-accent` | `oklch(0.922 0.014 172)` | `#E0EDE9` | Active navigation pill background |
| `--sidebar-accent-foreground` | `oklch(0.24 0.055 172)` | `#103D35` | Active navigation link ink |
| `--sidebar-border` | `oklch(0.895 0.007 80)` | `#DFDDD7` | Sidebar divider hairline |

### Dark Theme ("Obsidian Slate — Luminance Hierarchy")

| Token | Value (OKLCH) | Approx Hex | Usage |
|---|---|---|---|
| `--background` | `oklch(0.145 0.009 255)` | `#0D0F13` | Deep obsidian canvas |
| `--foreground` | `oklch(0.955 0.004 250)` | `#F2F3F5` | Crisp soft-white ink |
| `--card` | `oklch(0.185 0.011 255)` | `#14171D` | Elevated panel surface |
| `--surface-subtle` | `oklch(0.215 0.012 255)` | `#1A1E26` | Recessed wells & table headers |
| `--canvas` | `oklch(0.12 0.008 255)` | `#090A0D` | Drafting-board backdrop behind white paper sheets |
| `--popover` | `oklch(0.205 0.012 255)` | `#181C24` | Floating overlays |
| `--primary` | `oklch(0.74 0.125 170)` | `#2FD1AE` | Luminous teal accent (`> 9.5:1` with dark ink) |
| `--primary-foreground` | `oklch(0.16 0.035 172)` | `#07211C` | High-contrast dark ink on primary |
| `--secondary` | `oklch(0.235 0.012 255)` | `#20252F` | Secondary buttons & surfaces |
| `--muted` | `oklch(0.225 0.011 255)` | `#1E222B` | Meter tracks & subtle fills |
| `--muted-foreground` | `oklch(0.68 0.014 255)` | `#959CA9` | Secondary metadata (`>= 6.1:1` on card) |
| `--accent` | `oklch(0.245 0.035 172)` | `#152E2A` | Soft teal selection wash |
| `--accent-foreground` | `oklch(0.84 0.095 170)` | `#6EE7C8` | Ink on dark teal wash |
| `--destructive` | `oklch(0.64 0.19 22)` | `#E85461` | Errors & destructive actions |
| `--border` | `oklch(0.27 0.012 255)` | `#282D38` | Crisp hairline borders |
| `--input` | `oklch(0.305 0.014 255)` | `#313744` | Input field borders |
| `--ring` | `oklch(0.70 0.12 170)` | `#29C4A3` | Focus ring |
| `--sidebar` | `oklch(0.125 0.009 255)` | `#0A0B0F` | Deepest rail surface |
| `--sidebar-accent` | `oklch(0.225 0.032 172)` | `#132925` | Active navigation item |
| `--sidebar-accent-foreground` | `oklch(0.86 0.085 170)` | `#7CEAD0` | Active navigation ink |
| `--sidebar-border` | `oklch(0.245 0.011 255)` | `#222731` | Rail border |

### Semantic Status Palette

| Tone | Light Tint / Border / Ink | Dark Tint / Border / Ink | Meaning |
|---|---|---|---|
| **Success** | `emerald-600/10` / `emerald-600/25` / `emerald-800` | `emerald-400/12` / `emerald-400/25` / `emerald-300` | Ready, Approved, Verified, Succeeded, High Fit (`>=80`) |
| **Info** | `sky-600/10` / `sky-600/25` / `sky-800` | `sky-400/12` / `sky-400/25` / `sky-300` | Discovered, Applied, Exported, Submitted, Medium-High Fit (`70–79`) |
| **Warning** | `amber-600/10` / `amber-600/25` / `amber-800` | `amber-400/12` / `amber-400/25` / `amber-300` | Draft, Needs Review, Flagged, Stale, Moderate Fit (`55–69`) |
| **Danger** | `rose-600/10` / `rose-600/25` / `rose-800` | `rose-400/12` / `rose-400/25` / `rose-300` | Failed, Rejected, Blocking Issue, Low Fit (`<55`) |
| **AI / Active** | `indigo-600/10` / `indigo-600/25` / `indigo-700` | `indigo-400/12` / `indigo-400/25` / `indigo-300` | Running AI job, Interviewing, Active AI proposal |
| **Neutral** | `muted` / `border` / `muted-foreground` | `muted` / `border` / `muted-foreground` | Queued, Disabled, Not started, Archived |

---

## 3. Typography System

- **UI & Display Font:** `Geist` (`--font-geist-sans`) with OpenType features `"cv11", "ss01", "cv02"`.
- **Mono / Telemetry Font:** `Geist Mono` (`--font-geist-mono`) for version numbers (`v1`, `v3`), ATS percentages, fit scores, timestamps, board tokens, and code identifiers.
- **Tabular Figures:** Applied (`tabular-nums`) to all KPI figures, table counts, fit scores, zoom percentages, and pagination indices so columns align vertically.

| Role | Size / Line-Height | Weight | Tracking | Notes |
|---|---|---|---|---|
| Page Title (`h1`) | `24px–28px` / `1.2` | `600` (semibold) | `-0.025em` | Crisp editorial presence |
| Section Heading (`h2`) | `15px–16px` / `1.35` | `600` | `-0.015em` | Panel and card headers |
| Subheading (`h3`) | `13px–14px` / `1.4` | `600` | `-0.01em` | Accordion titles, sub-panels |
| Body | `14px` / `1.55` | `400` | `0` | Primary prose & job descriptions |
| Compact UI / Table | `13px` / `1.45` | `400–500` | `0` | Dense lists, inspector controls |
| Micro Eyebrow | `11px` / `1.2` | `600` | `+0.06em` | Uppercase sidebar groups, table `th`, KPI labels |
| Mono Metric | `26px–30px` / `1.1` | `600` | `-0.03em` | `tabular-nums` KPI readouts |

---

## 4. Spacing, Radius & Elevation

- **Base grid:** `4px` (`0.25rem`).
- **Page rhythm:** `space-y-6` (`24px`) between primary sections; `px-4 sm:px-6 lg:px-8` horizontal container gutters; `max-w-[1640px]` centered shell (keeps Resume Studio generous on 1440px+ monitors).
- **Border radius scale:**
  - `--radius: 0.5rem` (`8px`) base — noticeably sharper and more engineered than default `10px–16px` consumer cards.
  - `rounded-sm` (`4px`): badges, keyboard chips, micro-buttons.
  - `rounded-md` (`6px`): inputs, selects, buttons, nav items, inspector rows.
  - `rounded-lg` (`8px`): cards, studio panels, table shells, callouts.
  - `rounded-xl` (`12px`): dialogs, modals, main studio frame containers.
  - `rounded-full`: status dots, quick prompt chips, score pills.
- **Elevation (subtle & architectural):**
  - Default cards: `border border-border` + `--shadow-xs` (`0 1px 2px oklch(0.18 0.01 250 / 0.04)`).
  - Interactive hover cards: subtle border shift (`hover:border-foreground/20`) + `--shadow-sm`.
  - Document paper sheets inside drafting canvas: crisp multi-layer physical print shadow (`0 1px 2px rgba(0,0,0,0.08), 0 8px 24px -4px rgba(0,0,0,0.16)`).
  - Modals/popovers: crisp border + `--shadow-lg`.

---

## 5. Component Hierarchy & Patterns

### Buttons
- **Primary (`default`):** Solid Northstar Teal (`bg-primary text-primary-foreground`), subtle inner highlight, crisp hover deepen. Strictly 1 primary CTA per visual region.
- **Secondary (`secondary`):** Warm stone / dark slate surface for supporting actions.
- **Outline (`outline`):** Crisp `bg-card border-border` with subtle shadow and hover surface tint.
- **Ghost (`ghost`):** Transparent until hovered; used for icon controls, toolbar actions, and secondary links.
- **Destructive (`destructive`):** Crimson fill reserved strictly for irreversible deletions.

### Navigation Shell
- **Desktop Sidebar:** `w-60` (`240px`) expanded, `w-16` (`64px`) collapsed (exact `64px` preserved for E2E verification). Grouped into `Discover`, `Apply`, `Configure` with uppercase micro-eyebrows. Active route displays a crisp teal left indicator bar + soft teal accent wash.
- **Mobile Header:** Sticky `h-14` translucent bar with slide-out `Sheet` drawer, `Brand` monogram, and `ThemeToggle`.
- **Data-Mode Indicator:** Sleek compact pill/footer status card clearly distinguishing Connected account, Local database, and Demo mode without loud dashed warning boxes.

### Data Visualization & Meters
- **Fit Score (`FitScore`):** Compact tabular numeral paired with a sleek segmented/hairline horizontal bar using semantic thresholds (`>=80` emerald, `>=70` sky/teal, `>=55` amber, `<55` rose).
- **ATS Alignment Donut (`AtsDonut`):** Crisp SVG ring with subtle background track, rounded stroke cap, tabular central percentage, requirement count chips (`met / partial / missing`), and 4 collapsible horizontal diagnostic meters (`ATS Readability`, `Writing Quality`, `Candidate Fit`, `Keyword Matching`).

### Drafting Canvas (`PagePreview`)
- Matte architectural drafting backdrop (`.studio-canvas` subtle dot-grid in `var(--canvas)`) framing pure white 8.5×11" sheets.
- Integrated top toolbar: template label, live status dot (`Saved` / `Unsaved edits`), page counter, and crisp segmented zoom controls (`-`, `%`, `+`, `Fit`).

---

## 6. Motion & Micro-Interactions

- **Duration:** `150ms` for hover/focus/press; `200ms` for sidebar width and chevron rotation; `300–500ms` for score meter & donut stroke transitions.
- **Easing:** `cubic-bezier(0.2, 0.8, 0.2, 1)` (snappy settle, zero bounce).
- **Reduced Motion:** All transitions and animations honor `motion-reduce:transition-none` and `@media (prefers-reduced-motion: reduce)`.
- **Text Editing Safety:** Zero animation on input/textarea focus or layout shifts while typing.

---

## 7. Accessibility & Responsive Rules (WCAG 2.2 AA)

- **Contrast:** All text tokens meet `>= 4.5:1` (normal) and `>= 3:1` (large/UI controls) in both light and dark modes.
- **Keyboard & Focus:** Visible `focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1` on every interactive element; skip-to-content link; Escape closes dialogs and drawers with focus restoration; keyboard-reachable horizontal table scroll regions (`tabIndex={0}`).
- **Semantics:** Preserves single `h1` per route, landmark regions (`nav`, `main`, `aside`, `section`), unique element IDs across responsive duplicated controls, and `aria-live="polite"` for dynamic counts/status updates.
- **Responsive Breakpoints:**
  - `>= 1280px (xl)`: Full 3-pane Resume Studio (`340px | 1fr | 360px`), Employer Boards table view, 5-column telemetry strip.
  - `1024px–1279px (lg)`: Desktop sidebar + 2-column Explorer / Dashboard layouts; Resume Studio tabbed pane switcher.
  - `< 1024px`: Sticky mobile header + slide-over navigation drawer; Jobs filters in slide-over sheet; Boards card list; single-column stacked panels with zero horizontal page overflow down to `390px`.
