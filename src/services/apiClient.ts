export async function postJson<T>(
  url: string,
  payload: unknown,
  fallbackError = 'Request failed.'
): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (response.status === 413) {
    throw new Error(
      'Captured photo was too large to upload. Try zooming in or retaking.'
    );
  }

  const rawText = await response.text().catch(() => '');
  const trimmed = rawText.trim();
  const contentType = response.headers.get('content-type') || '';

  const looksLikeHtml =
    trimmed.startsWith('<!') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<HTML') ||
    contentType.includes('text/html');

  if (looksLikeHtml) {
    throw new Error(
      `The AI service returned a web page instead of JSON (HTTP ${response.status}). Refresh the app tab or open it directly in your browser and try again.`
    );
  }

  let parsed: unknown = null;
  if (trimmed) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      if (!response.ok) {
        throw new Error(`${fallbackError} (HTTP ${response.status})`);
      }
      throw new Error(
        `Received an unexpected response format from ${url} (HTTP ${response.status}).`
      );
    }
  }

  if (!response.ok) {
    const serverErr =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : undefined;
    throw new Error(serverErr || `${fallbackError} (HTTP ${response.status})`);
  }

  return (parsed ?? {}) as T;
}
