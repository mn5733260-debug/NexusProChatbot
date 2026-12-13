export function dayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export function weekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const diff = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - diff);
  return d.toISOString().slice(0, 10);
}

export function nextDayReset(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}

export function nextWeekReset(date = new Date()) {
  const d = new Date(`${weekKey(date)}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString();
}

export async function usageSummary(store, user, config) {
  const today = dayKey();
  const week = weekKey();
  const [messages, images, videos] = await Promise.all([
    store.find('messages', (m) => m.user_id === user.id && m.role === 'user'),
    store.find('images', (i) => i.user_id === user.id),
    store.find('videos', (v) => v.user_id === user.id && v.status !== 'failed'),
  ]);

  const messagesToday = messages.filter((m) => String(m.created_at || '').slice(0, 10) === today).length;
  const imagesToday = images.filter((i) => i.day_key === today).length;
  const videoSecondsWeek = videos
    .filter((v) => v.week_key === week)
    .reduce((sum, v) => sum + Number(v.duration_seconds || 0), 0);

  return {
    messages: {
      used: messagesToday,
      limit: config.limits.messagesPerDay,
      remaining: Math.max(0, config.limits.messagesPerDay - messagesToday),
      resetAt: nextDayReset(),
    },
    images: {
      used: imagesToday,
      limit: config.limits.imagesPerDay,
      remaining: Math.max(0, config.limits.imagesPerDay - imagesToday),
      resetAt: nextDayReset(),
    },
    video: {
      secondsUsed: videoSecondsWeek,
      secondsLimit: config.limits.videoWeeklySeconds,
      secondsRemaining: Math.max(0, config.limits.videoWeeklySeconds - videoSecondsWeek),
      minSeconds: config.limits.videoMinSeconds,
      maxSeconds: config.limits.videoMaxSeconds,
      resetAt: nextWeekReset(),
    },
  };
}
