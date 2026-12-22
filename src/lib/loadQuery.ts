import type { QueryParams } from "sanity";
import { sanityClient } from "sanity:client";
import { isPreview, readToken } from "./previewMode";

/**
 * Single entry point for every Sanity query, so the Studio's Preview tab
 * (the Presentation tool -- see sanity.config.ts) can swap the whole site
 * over to unpublished content in one place.
 *
 * Two modes:
 *
 * - Normal (every visitor): the published content.
 *
 * - Preview, only for someone who opened the Studio's Preview tab (see
 *   src/lib/previewMode.ts): drafts, straight from the API, with "stega"
 *   markers -- invisible characters recording which document and field each
 *   string came from, which is how a click on a heading opens that field.
 */

/** Tracks the one-time warning for a token that exists but isn't accepted. */
let warnedAboutRejectedToken = false;

export async function loadQuery<QueryResponse>({
  query,
  params,
}: {
  query: string;
  params?: QueryParams;
}): Promise<QueryResponse> {
  if (!isPreview()) {
    return fetchPublished<QueryResponse>(query, params);
  }

  try {
    const { result } = await sanityClient.fetch<QueryResponse>(query, params ?? {}, {
      filterResponse: false,
      perspective: "drafts",
      resultSourceMap: "withKeyArraySelector",
      useCdn: false,
      token: readToken(),
      stega: {
        enabled: true,
        // The built-in filter already skips strings where invisible
        // characters would break something rather than help -- anything
        // under a key starting with `_` (image asset `_ref`s), plus a
        // denylist that includes `href` (so the service links keep
        // working). It does not skip `metaDescription`, which we render
        // into a <meta> tag where stega would be invisible padding in page
        // metadata instead of a clickable overlay, so exclude that here.
        filter: (props) =>
          props.sourcePath.at(-1) === "metaDescription"
            ? false
            : props.filterDefault(props),
      },
    });

    return result;
  } catch (err) {
    // A token that Sanity rejects (wrong project, revoked, typo) would
    // otherwise bubble up to each caller's catch block and fall all the way
    // back to the hardcoded content in src/content/*.ts -- so a bad token
    // would hide the real CMS content rather than just the click-to-edit
    // overlay. Retry once as an anonymous published read: the Preview tab
    // then shows the same content the live site does, and only the
    // click-to-edit overlay is missing.
    if (!isAuthError(err)) throw err;

    if (!warnedAboutRejectedToken) {
      warnedAboutRejectedToken = true;
      console.warn(
        `[sanity] SANITY_API_READ_TOKEN was rejected (${describeAuthError(err)}). ` +
          "Falling back to published content, so the Preview tab will work but " +
          "without click-to-edit. Check that the token was created in the same " +
          "project as PUBLIC_SANITY_PROJECT_ID, with the Viewer role."
      );
    }

    return fetchPublished<QueryResponse>(query, params);
  }
}

/**
 * The plain, public read the live site uses: Sanity's CDN (apicdn), with the
 * live API only as a fallback.
 *
 * Why the CDN: the live API's monthly request quota is shared with everything
 * that writes (Adaptify publishing posts, the Studio, Ops). Page renders --
 * mostly crawlers hitting pages whose cached copy had expired -- used it up in
 * Nov 2026 and took the site down. The CDN has its own, larger quota.
 *
 * The CDN can lag a publish by a moment, so /api/revalidate re-renders the
 * changed pages twice (see there) instead of once, right after the webhook.
 */
async function fetchPublished<QueryResponse>(
  query: string,
  params?: QueryParams
): Promise<QueryResponse> {
  const options = {
    filterResponse: false,
    perspective: "published",
    resultSourceMap: false,
    useCdn: true,
    stega: false,
  } as const;

  try {
    const { result } = await sanityClient.fetch<QueryResponse>(query, params ?? {}, options);
    return result;
  } catch (err) {
    // CDN quota (402), rate limit (429), outage (5xx) or network error: try
    // the live API once. Anything else (a bad query) would fail there too.
    const status = (err as { statusCode?: number }).statusCode;
    if (status !== undefined && status !== 402 && status !== 429 && status < 500) throw err;
    console.warn(`[sanity] CDN returned ${status ?? "a network error"}; reading from the API instead.`);
    const { result } = await sanityClient.fetch<QueryResponse>(query, params ?? {}, { ...options, useCdn: false });
    return result;
  }
}

function isAuthError(err: unknown): boolean {
  const status = (err as { statusCode?: number; response?: { statusCode?: number } })
    ?.response?.statusCode ?? (err as { statusCode?: number })?.statusCode;
  return status === 401 || status === 403;
}

function describeAuthError(err: unknown): string {
  const body = (err as { response?: { body?: { error?: { description?: string } } } })
    ?.response?.body?.error?.description;
  return body || (err as Error)?.message || "unknown reason";
}
