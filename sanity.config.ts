import { defineConfig } from "sanity";
import { structureTool } from "sanity/structure";
import { presentationTool, defineLocations, defineDocuments } from "sanity/presentation";
import { media } from "sanity-plugin-media";
import { schemaTypes } from "./src/sanity/schemaTypes";
import { structure } from "./src/sanity/structure";

// Embedded Sanity Studio config -- served at /studio (see the `sanity()`
// integration entry in astro.config.mjs). This is the admin UI for editing
// content; it does not affect how the public site renders.
//
// PUBLIC_SANITY_PROJECT_ID / PUBLIC_SANITY_DATASET come from .env (see
// .env.example) -- until real values are set, the Studio will load but
// won't be able to reach a real dataset.
export default defineConfig({
  name: "synergy-labs",
  title: "Synergy Labs",
  // Same fallback as astro.config.mjs -- see the note on the sanity() call there.
  projectId: import.meta.env.PUBLIC_SANITY_PROJECT_ID || "toot3mhg",
  dataset: import.meta.env.PUBLIC_SANITY_DATASET || "production",
  // Content Releases and Scheduled Drafts (built on releases) are paid-plan
  // features: on this project's plan the release limit is 0, so the Studio's
  // attempt to create one fails with 403 "releaseLimitExceededError".
  releases: { enabled: false },
  scheduledDrafts: { enabled: false },
  plugins: [
    // Translations sorted into folders: see src/sanity/structure.ts.
    structureTool({ structure }),
    // The "Media" tab: every uploaded image and file in one browsable grid,
    // with search, tags, alt text and which documents use each one.
    //
    // Its "unused" filter only sees images referenced as image fields. The
    // blog bodies point at theirs by URL inside articleHtml (see
    // scripts/migrate-webflow-assets.mjs), so those show as unused while
    // every post depends on them -- never bulk-delete from that view.
    media(),
    // The "Preview" tab in the Studio navbar: the live site in an iframe
    // next to the document editor, with click-to-edit overlays on any text
    // that came from Sanity. The overlay is src/components/StudioPreview.astro;
    // drafts are switched on per editor by src/lib/previewMode.ts.
    presentationTool({
      title: "Preview",
      previewUrl: {
        // The Studio is embedded in the site itself, so the site to preview
        // is whatever origin the Studio is being served from -- localhost
        // in dev, the deployed domain in production. `initial` defaults to
        // location.origin; the '/' just picks the homepage as the first
        // thing an editor sees.
        initial: "/",
        // Shows drafts to this editor only. See src/lib/previewMode.ts.
        previewMode: { enable: "/api/preview/enable" },
      },
      resolve: {
        // Given an open document, where on the site does it appear? These
        // become the "Locations" list in the Preview tab so an editor can
        // jump straight to the page their edit affects.
        locations: {
          service: defineLocations({
            select: { title: "title", href: "href" },
            resolve: (doc) => ({
              locations: [
                // A service's own detail page, if it has one.
                ...(doc?.href
                  ? [{ title: doc.title || "Service page", href: doc.href }]
                  : []),
                // Every service also renders as a card in the homepage
                // Services grid, so that's always a valid location.
                { title: "Homepage (Services grid)", href: "/" },
                { title: "Our Services", href: "/our-services" },
              ],
            }),
          }),
        },
        // The inverse: when an editor navigates the preview iframe to a
        // URL, which document should the editor pane open? Without this,
        // browsing to a service page leaves the pane on whatever was last
        // selected.
        mainDocuments: defineDocuments([
          {
            route: "/our-services/:slug",
            filter: `_type == "service" && href == "/our-services/" + $slug`,
          },
        ]),
      },
    }),
  ],
  schema: {
    types: schemaTypes,
  },
});
