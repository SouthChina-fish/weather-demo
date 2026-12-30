(() => {
  const snapshot = document.getElementById('snapshot');
  const dateControl = document.getElementById('observation-date');
  const history = document.getElementById('daily-history');
  const readings = [...document.querySelectorAll('[data-reading]')];
  const records = new Map();

  function showReading(element, value) {
    const missing = value == null;
    element.textContent = missing ? '缺测' : value.toFixed(1);
    element.classList.toggle('reading-status', missing);
  }

  function renderDay(date) {
    const selected = records.get(date);
    for (const reading of readings) {
      showReading(reading, selected?.[reading.dataset.reading]);
    }

    const tableBody = history.tBodies[0];
    tableBody.replaceChildren();
    const day = new Date(`${date}T00:00:00Z`);
    for (let index = 0; index < 7; index += 1) {
      const dayKey = day.toISOString().slice(0, 10);
      const record = records.get(dayKey);
      const row = tableBody.insertRow();
      const label = document.createElement('th');
      const dayLabel = document.createElement('time');
      label.scope = 'row';
      dayLabel.dateTime = dayKey;
      dayLabel.textContent = dayKey.slice(5);
      dayLabel.setAttribute('aria-label', dayKey);
      label.append(dayLabel);
      row.append(label);
      for (const reading of readings) {
        showReading(row.insertCell(), record?.[reading.dataset.reading]);
      }
      day.setUTCDate(day.getUTCDate() - 1);
    }
  }

  function isDailyRecord(record) {
    if (!record || typeof record.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(record.date)) return false;
    const parsed = new Date(`${record.date}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === record.date &&
      readings.every(({ dataset }) => record[dataset.reading] === null || Number.isFinite(record[dataset.reading]));
  }

  async function loadSnapshot() {
    snapshot.textContent = '正在加载日汇总…';
    try {
      const response = await fetch('./daily.json');
      if (!response.ok) throw new Error('Snapshot request failed');
      const days = await response.json();
      if (!Array.isArray(days) || !days.every(isDailyRecord)) throw new Error('Invalid snapshot');
      if (days.length === 0) {
        snapshot.textContent = '暂无可展示的日汇总';
        return;
      }

      for (const day of days) records.set(day.date, day);
      const dates = [...records.keys()].sort().reverse();
      const [latest] = dates;
      dateControl.replaceChildren(...dates.map(date => new Option(date, date)));
      dateControl.disabled = dates.length === 1;
      renderDay(latest);
      snapshot.textContent = `数据快照截至 ${latest}（北京时间）`;
      history.hidden = false;
      document.getElementById('history-empty').hidden = true;
    } catch {
      snapshot.textContent = '日汇总暂时无法加载';
    }
  }

  dateControl.addEventListener('change', () => renderDay(dateControl.value));
  loadSnapshot();
})();
