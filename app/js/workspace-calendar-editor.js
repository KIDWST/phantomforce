import { projectCalendarTimeChoices } from './project-calendar.js?v=phantom-live-20261221-418';

const offsetDate = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);

function localMinute(instant, zone) {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
  return [values.year + '-' + values.month + '-' + values.day, values.hour + ':' + values.minute];
}

export function renderWorkspaceCalendarEditor(dialog, options) {
  const doc = dialog.ownerDocument;
  dialog.innerHTML = '<form data-wcal-event-form>' +
    '<header class="wcal-event-title"><div><h2 id="wcal-event-editor-title"></h2>' +
    '<p data-wcal-event-destination></p></div><button type="button" class="wcal-icon-button" data-wcal-editor-close aria-label="Close event editor">×</button></header>' +
    '<fieldset data-wcal-event-fields><label>Event title<input name="title" maxlength="300" required></label>' +
    '<label>Location <small>(optional)</small><input name="location" maxlength="500"></label>' +
    '<label class="wcal-event-all-day"><input type="checkbox" name="allDay"> All day</label>' +
    '<div class="wcal-event-dates"><div><label>Start date<input type="date" name="start" required></label>' +
    '<label>Start time<input type="time" name="startTime" required></label>' +
    '<label hidden>Start UTC offset<select name="startOffset"></select></label></div>' +
    '<div><label><span data-wcal-event-end-label>End date</span><input type="date" name="end" required></label>' +
    '<label>End time<input type="time" name="endTime" required></label>' +
    '<label hidden>End UTC offset<select name="endOffset"></select></label></div></div>' +
    '<p class="wcal-event-timezone" data-wcal-event-timezone></p></fieldset>' +
    '<p class="wcal-event-feedback" data-wcal-event-error role="alert" hidden></p>' +
    '<footer class="wcal-event-actions"><button type="button" class="wcal-label-button" data-wcal-draft-project hidden>Draft project</button>' +
    '<button type="button" class="wcal-label-button" data-wcal-editor-cancel>Cancel</button>' +
    '<button type="submit" class="wcal-label-button wcal-event-primary" data-wcal-event-save>Save event</button></footer></form>';
  const find = selector => dialog.querySelector(selector);
  const form = find('[data-wcal-event-form]');
  const fields = find('[data-wcal-event-fields]');
  const field = name => form.elements.namedItem(name);
  const heading = find('h2');
  const closeButton = find('[data-wcal-editor-close]');
  const cancelButton = find('[data-wcal-editor-cancel]');
  const saveButton = find('[data-wcal-event-save]');
  const projectButton = find('[data-wcal-draft-project]');
  const feedback = find('[data-wcal-event-error]');
  const timeZone = find('[data-wcal-event-timezone]');
  let context, originalFields, submitting = false;
  const attempts = new Map();
  const currentFields = () => JSON.stringify([
    field('title').value, field('location').value, field('allDay').checked,
    ...['start', 'end', 'startTime', 'endTime', 'startOffset', 'endOffset'].map(name => field(name).value),
  ]);
  const projectReady = () => Boolean(context?.canDraftProject && !submitting && currentFields() === originalFields);

  function updateProjectAction() {
    projectButton.disabled = !projectReady();
  }

  function close(restore = true) {
    const before = context;
    submitting = false;
    context = null;
    if (dialog.open) dialog.close();
    if (!restore || !before || !options.isActive()) return;
    const trigger = before.trigger;
    const target = trigger?.isConnected && !trigger.hidden ? trigger : options.restoreFocus(before);
    target?.focus({ preventScroll: true });
  }

  function setFeedback(message = '') {
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  function syncTimes(reset = false) {
    const allDay = field('allDay').checked;
    timeZone.hidden = allDay;
    find('[data-wcal-event-end-label]').textContent = allDay ? 'Last day' : 'End date';
    for (const side of ['start', 'end']) {
      const time = field(side + 'Time'), offset = field(side + 'Offset');
      const choices = allDay ? [] : projectCalendarTimeChoices(field(side).value + 'T' + time.value, context.zone);
      const current = reset ? '' : offset.value;
      time.disabled = time.parentElement.hidden = allDay;
      offset.disabled = offset.parentElement.hidden = choices.length < 2;
      offset.required = choices.length > 1;
      if (offset.disabled) {
        offset.replaceChildren();
        continue;
      }
      const before = context.event?.allDay === false ? Date.parse(context.event[side]) : NaN;
      const original = choices.find(choice => Math.floor(before / 60000) === Math.floor(choice.instant / 60000));
      offset.replaceChildren(new Option('Choose the time occurrence', ''), ...choices.map(choice =>
        new Option('UTC' + choice.offset, choice.offset)));
      offset.value = choices.some(choice => choice.offset === current) ? current : original?.offset ?? '';
    }
  }

  function readTime(side) {
    const local = field(side).value + 'T' + field(side + 'Time').value;
    const choices = projectCalendarTimeChoices(local, context.zone);
    if (!choices.length) throw new Error('Choose a ' + side + ' time that exists in the calendar’s time zone.');
    const choice = choices.length === 1 ? choices[0] : choices.find(entry => entry.offset === field(side + 'Offset').value);
    if (!choice) throw new Error('The ' + side + ' time occurs twice. Choose its UTC offset.');
    const original = context.event?.allDay === false ? Date.parse(context.event[side]) : NaN;
    return Math.floor(original / 60000) === Math.floor(choice.instant / 60000) ? context.event[side] : choice.iso;
  }

  function readEvent() {
    const title = field('title').value.trim(), location = field('location').value.trim();
    if (!title || /[\u0000-\u001f\u007f]/u.test(title + location)) throw new Error('Enter a valid event title and location.');
    const allDay = field('allDay').checked;
    const start = allDay ? field('start').value : readTime('start');
    const end = allDay ? offsetDate(field('end').value, 1) : readTime('end');
    if (Date.parse(end) <= Date.parse(start)) {
      throw new Error(allDay ? 'The last day must be on or after the start date.' : 'Choose an end time after the start time.');
    }
    return { title, location, start, end, allDay };
  }

  function setBusy(busy, draftingProject = false) {
    submitting = busy;
    fields.disabled = saveButton.disabled = busy || Boolean(context?.readOnly);
    closeButton.disabled = cancelButton.disabled = busy;
    form.setAttribute('aria-busy', String(busy));
    saveButton.textContent = busy && !draftingProject ? 'Saving…' : 'Save event';
    projectButton.textContent = busy && draftingProject ? 'Checking event…' : 'Draft project';
    updateProjectAction();
  }

  function open(details) {
    if (context || !options.isActive()) return;
    context = details;
    const { event, day, zone, calendarName, projectDraft, readOnly } = details;
    form.reset();
    setBusy(false);
    setFeedback();
    form.toggleAttribute('data-wcal-project-draft', Boolean(projectDraft));
    projectButton.hidden = !details.canDraftProject;
    saveButton.hidden = Boolean(readOnly);
    cancelButton.textContent = readOnly ? 'Close' : 'Cancel';
    heading.textContent = readOnly ? 'Google event' : event ? 'Edit Google event' : projectDraft ? 'Draft Google event' : 'New Google event';
    find('[data-wcal-event-destination]').textContent = 'Google Calendar · ' + calendarName;
    timeZone.textContent = 'Times use ' + zone.replaceAll('_', ' ') + '.';
    field('title').value = event?.title ?? projectDraft?.title ?? '';
    field('location').value = event?.location ?? '';
    field('allDay').checked = event?.allDay ?? false;
    const [start, startTime] = event?.allDay === false ? localMinute(event.start, zone) : [event?.start ?? day, projectDraft ? '' : '09:00'];
    const [end, endTime] = event?.allDay === false ? localMinute(event.end, zone) : [event ? offsetDate(event.end, -1) : day, projectDraft ? '' : '10:00'];
    field('start').value = start;
    field('end').value = end;
    field('startTime').value = startTime;
    field('endTime').value = endTime;
    syncTimes(true);
    originalFields = currentFields();
    updateProjectAction();
    dialog.showModal();
    const initialFocus = readOnly ? projectButton : field(projectDraft ? (start ? 'startTime' : 'start') : 'title');
    initialFocus.focus();
    return true;
  }

  closeButton.addEventListener('click', () => close());
  cancelButton.addEventListener('click', () => close());
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!submitting) close();
  });
  form.addEventListener('input', event => {
    if (['start', 'end', 'startTime', 'endTime', 'allDay'].includes(event.target.name)) syncTimes(true);
    if (event.target.name === 'start' && !context?.event && field('start').value > field('end').value) {
      field('end').value = field('start').value;
      syncTimes(true);
    }
    updateProjectAction();
  });
  form.addEventListener('change', updateProjectAction);
  projectButton.addEventListener('click', async () => {
    if (!projectReady() || !options.isActive()) return;
    const editing = context;
    const isCurrent = () => context === editing && options.isActive();
    setFeedback();
    setBusy(true, true);
    try {
      await options.draftProject(editing, isCurrent);
      if (isCurrent()) close(false);
    } catch (error) {
      if (!isCurrent()) return;
      setBusy(false);
      setFeedback(error.message);
      projectButton.focus();
    }
  });
  form.addEventListener('submit', async submit => {
    submit.preventDefault();
    if (!context || context.readOnly || submitting || !options.isActive()) return;
    let event;
    try {
      event = readEvent();
    } catch (error) {
      setFeedback(error instanceof RangeError ? 'Choose valid start and end dates.' : error.message);
      return;
    }
    const editing = context;
    const draftKey = JSON.stringify([editing.binding, event]);
    const nonce = editing.event ? undefined : attempts.get(draftKey) ?? doc.defaultView.crypto.randomUUID();
    if (nonce) attempts.set(draftKey, nonce);
    setFeedback();
    setBusy(true);
    try {
      await options.save(editing, event, nonce);
      if (context === editing && options.isActive()) {
        if (nonce) attempts.delete(draftKey);
        close();
      }
    } catch (error) {
      if (context !== editing || !options.isActive()) return;
      setBusy(false);
      setFeedback(error.message);
      saveButton.focus();
    }
  });

  return {
    open,
    close,
    reset() {
      attempts.clear();
      close(false);
    },
  };
}
