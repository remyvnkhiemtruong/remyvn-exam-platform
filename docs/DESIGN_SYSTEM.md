# Portal design system

Updated 28 November 2026. Tokens live in `apps/web/src/design-system/tokens.css`; components and layouts in `portal.css` are scoped to `.portal-shell`. They do not style exam-room roots or their dialogs.

| Token         | Light value | Use                           |
| ------------- | ----------- | ----------------------------- |
| Primary       | `#183D74`   | Navigation, actions, headings |
| Primary hover | `#142F5A`   | Action hover                  |
| Text          | `#0F172A`   | Main reading text             |
| Secondary     | `#475569`   | Supporting information        |
| Background    | `#FFFFFF`   | Content                       |
| Surface       | `#F5F7FB`   | Section separation            |
| Border        | `#DCE3EC`   | Dividers                      |
| Success       | `#176238`   | Verified active state         |
| Focus         | `#1D5ED2`   | Keyboard focus                |

Locally bundled Be Vietnam Pro, four weights; Arial is a fallback. Portal body is 15px; form inputs are 16px; primary controls have at least 44px height. Maximum content width is 1440px with responsive gutters. Flat borders, moderate 5–6px corners and very limited shadow replace orbit decorations. No auto-carousel, invented metrics or institutional emblems.

Home uses a real V-SAT implementation screenshot, converted to WebP. The visible candidate is a synthetic development account. It is an illustration of this system, not a screenshot of an official service. HSA/QDA names are ordinary text everywhere.

Native details/summary provide exam navigation and research disclosures. Semantic headings, descriptive links, explicit input names, linked validation errors, focus rings and Radix dialog focus containment are retained. The owner-controlled dark theme is limited to portal tokens; rooms/results explicitly use a light color scheme. See ACCESSIBILITY_REPORT for unverified acceptance work.
