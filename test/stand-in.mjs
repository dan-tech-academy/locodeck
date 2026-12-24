// Answers of the server in a browser suite, where the server that runs has none to give.

/**
 * Answers for what the server of this checkout may not do yet. It is asked first, and `answer(body)`, which
 * can be null, counts only where it refuses. Everything that was asked is in the list that comes back.
 */
export async function standIn(page, path, answer) {
  const asked = [];
  await page.route(`**/v1/projects/*/${path}`, async (route) => {
    const body = route.request().postDataJSON();
    asked.push(body);
    const response = await route.fetch();
    const json = response.status() === 400 ? await answer(body) : null;
    return json ? route.fulfill({ json }) : route.fulfill({ response });
  });
  return asked;
}

/** What a dry run says of a file, for standIn(): its format, and what it would do in one language. */
export const looksLike = (format, { total = 2, inserted = total, updated = 0, skipped = 0, languages = null } = {}) => (body) =>
  !body.dry_run ? null : languages && !body.language
    ? { dry_run: true, format, file_languages: languages, total_entries: total }
    : { dry_run: true, format, file_languages: languages, language: body.language, total_entries: total, inserted, updated, unchanged: total - inserted - updated - skipped, created_keys: 0, ...(skipped ? { skipped } : {}), next_offset: null };
