// @ts-check
/**
 * What `npm run setup` says when wrangler stops for a reason that is about the Cloudflare account,
 * not about Shuttle. Pure: wrangler's text goes in, plain words (with the exact place to click in
 * the Cloudflare dashboard) come out. Used by scripts/setup.mjs; tested in test/setup-problems.test.js.
 */

/** @typedef {{ kind: 'not-logged-in'|'r2-not-enabled'|'no-subdomain', title: string, steps: string[] }} SetupProblem */

/**
 * Looks for the three account problems, in the order they have to be fixed: sign in first, then
 * storage, then the workers.dev address. Returns the first that matches, or null.
 * @param {string} output What wrangler printed (stdout and stderr together).
 * @returns {SetupProblem|null}
 */
export function diagnoseWrangler(output) {
  if (
    /not authenticated|not logged in|please run [`'"]?wrangler login/i.test(output) ||
    /non-interactive environment[^\n]*CLOUDFLARE_API_TOKEN/i.test(output)
  ) {
    return {
      kind: 'not-logged-in',
      title: "You're not signed in to Cloudflare yet.",
      steps: [
        'Run this in the server folder: npx wrangler login',
        'A browser window opens. Sign in, then click Allow.',
        'Run npm run setup again.',
      ],
    };
  }
  if (/enable R2 through the Cloudflare Dashboard/i.test(output) || /\[code: 10042\]/.test(output)) {
    return {
      kind: 'r2-not-enabled',
      title: "Your Cloudflare account doesn't have storage turned on yet. Shuttle keeps your videos there, so it has to be on.",
      steps: [
        'Open dash.cloudflare.com and sign in.',
        'In the left menu click Storage & databases, then R2 Object Storage.',
        'Click the button that turns it on (it may say Purchase R2 Plan or Add R2 subscription) and pick the free plan. Cloudflare may ask for a card; you are not charged while all your buckets together stay within the free 10 GB.',
        'Run npm run setup again.',
      ],
    };
  }
  if (
    /register a workers\.dev subdomain/i.test(output) ||
    /what would you like your workers\.dev subdomain to be/i.test(output) ||
    /no workers\.dev subdomain/i.test(output) ||
    /workers\.dev subdomain[^\n]*(not (yet )?(registered|set)|required)/i.test(output)
  ) {
    return {
      kind: 'no-subdomain',
      title: "Your Cloudflare account doesn't have a workers.dev address yet. That is the first part of your server's web address.",
      steps: [
        'Open dash.cloudflare.com and sign in.',
        'In the left menu click Workers & Pages (it may say Compute), then Overview.',
        'Find Subdomain on the right side and click Set up (or Change). Pick a name and save.',
        'Run npm run setup again.',
      ],
    };
  }
  return null;
}

/**
 * The explanation to print: what is missing, then numbered steps. Empty for null.
 * @param {SetupProblem|null} problem
 * @returns {string}
 */
export function formatProblem(problem) {
  if (!problem) return '';
  const steps = problem.steps.map((s, i) => `  ${i + 1}. ${s}`);
  return `\n${problem.title}\n\nTo fix it:\n${steps.join('\n')}\n\nNothing you made so far is lost; running setup again picks up where it stopped.`;
}
