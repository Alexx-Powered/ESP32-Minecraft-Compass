const VIEW_COUNTER_URL =
  "https://YOUR_WORKER.YOUR_ACCOUNT_SUBDOMAIN.workers.dev/api/view";

export async function updateViewCount(targetElement) {
  try {
    const response = await fetch(VIEW_COUNTER_URL, {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer"
    });

    if (!response.ok) return null;

    const payload = await response.json();
    if (!Number.isSafeInteger(payload?.total) || payload.total < 0) return null;

    if (targetElement) {
      targetElement.textContent = new Intl.NumberFormat().format(payload.total);
    }
    return payload.total;
  } catch {
    return null;
  }
}
