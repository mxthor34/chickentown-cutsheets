/*
 * Chickentown cut sheets — client application logic.
 *
 * Plain JavaScript, no framework, no build step. The REST shape and every
 * field name come from ../CONTRACT.md — keep the two in sync.
 *
 * Data lives in three localStorage keys:
 *   records  - one entry per cut sheet made on this device. Its `submission_id`
 *              is the UUID v4 this client generated and sent as `id`.
 *   queue    - pending network operations (create submission / request edit)
 *   draft    - the in-progress new sheet, so a reload does not lose work
 *
 * Edits NEVER overwrite a stored submission. They create a separate edit
 * request with proposed_answers for a manager to approve.
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------- constants
  var STORE_RECORDS = 'rbf_cutsheet_records_v1';
  var STORE_QUEUE = 'rbf_cutsheet_queue_v1';
  var STORE_DRAFT = 'rbf_cutsheet_draft_v1';
  var RETRY_MS = 60000; // retry queued operations every minute
  var MAX_ATTEMPTS = 5; // after this many failed tries, keep the op but stop retrying

  // Bird counts, grouped by role. Services are NOT part of the primary total.
  var BROILER_PRIMARY = [
    'b_cut_whole', 'b_cut_half', 'b_cut_spatch', 'b_cut_quarter', 'b_cut_full'
  ];
  var BROILER_SERVICE = ['b_deboned_thighs', 'b_deboned_drumsticks', 'b_whole_leg'];

  var TURKEY_PRIMARY = ['t_whole_turkeys', 't_full_cut'];

  // Ground/sausage are percentages of the flock, not bird counts.
  var PCT_KEYS = [
    'b_ground_plain_pct', 'b_sausage_hot_italian_pct', 'b_sausage_sweet_italian_pct',
    'b_sausage_breakfast_pct', 'b_sausage_chorizo_pct',
    't_ground_plain_pct', 't_sausage_hot_italian_pct', 't_sausage_sweet_italian_pct',
    't_sausage_breakfast_pct', 't_sausage_chorizo_pct'
  ];
  var TURKEY_SERVICE = ['t_deboned_thighs', 't_deboned_drumsticks'];

  // Organs: each option is a % of that organ (same menu as bone parts).
  var ORGAN_OPTIONS = {
    b_livers: [
      ['b_livers_bulk_pct', '$2 per 10-lb bag'],
      ['b_livers_retail_pct', '$2 per 1-lb retail-ready pack'],
      ['b_livers_pet_treat_pct', '$4 per 4-oz dehydrated pack'],
      ['b_livers_no_back_pct', 'Do not want back ($0)']
    ],
    b_hearts: [
      ['b_hearts_bulk_pct', '$2 per 10-lb bag'],
      ['b_hearts_retail_pct', '$2 per 1-lb retail-ready pack'],
      ['b_hearts_pet_treat_pct', '$4 per 4-oz dehydrated pack'],
      ['b_hearts_no_back_pct', 'Do not want back ($0)']
    ],
    t_livers: [
      ['t_livers_bulk_pct', '$2 per 10-lb bag'],
      ['t_livers_retail_pct', '$2 per 1-lb retail-ready pack'],
      ['t_livers_no_back_pct', 'Do not want back ($0)']
    ],
    t_hearts: [
      ['t_hearts_bulk_pct', '$2 per 10-lb bag'],
      ['t_hearts_retail_pct', '$2 per 1-lb retail-ready pack'],
      ['t_hearts_no_back_pct', 'Do not want back ($0)']
    ]
  };
  var ORGAN_PCT_KEYS = Object.keys(ORGAN_OPTIONS).reduce(function (all, group) {
    return all.concat(ORGAN_OPTIONS[group].map(function (option) { return option[0]; }));
  }, []);
  // Bone parts: each option is a % of that part (sausage-style), including
  // the $0 "Do not want back" option.
  var BONE_OPTIONS = {
    b_feet: [
      ['b_feet_retail_pct', '$2 per 1-lb retail pack'],
      ['b_feet_bulk_pct', '$2 per ~30-lb lined bulk box'],
      ['b_feet_pet_treat_pct', '$4 per 4-oz dehydrated pet treat pack'],
      ['b_feet_broth_pct', '$4 per quart bone broth production'],
      ['b_feet_no_back_pct', 'Do not want back ($0)']
    ],
    b_neck: [
      ['b_neck_retail_pct', '$2 per 1-lb retail pack'],
      ['b_neck_bulk_pct', '$2 per ~30-lb lined bulk box'],
      ['b_neck_pet_treat_pct', '$4 per 4-oz dehydrated pet treat pack'],
      ['b_neck_broth_pct', '$4 per quart bone broth production'],
      ['b_neck_no_back_pct', 'Do not want back ($0)']
    ],
    b_backs: [
      ['b_backs_retail_pct', '$2 per 3-5-lb retail pack / stock bag'],
      ['b_backs_bulk_pct', '$2 per ~30-lb lined bulk box'],
      ['b_backs_pet_meal_pct', '$5 per 1-lb ground pet meal'],
      ['b_backs_broth_pct', '$4 per quart bone broth production'],
      ['b_backs_no_back_pct', 'Do not want back ($0)']
    ],
    t_feet: [
      ['t_feet_retail_pct', '$2 per 1-lb retail pack'],
      ['t_feet_bulk_pct', '$2 per ~30-lb lined bulk box'],
      ['t_feet_broth_pct', '$4 per quart bone broth production'],
      ['t_feet_no_back_pct', 'Do not want back ($0)']
    ],
    t_neck: [
      ['t_neck_retail_pct', '$2 per 1-lb retail pack'],
      ['t_neck_bulk_pct', '$2 per ~30-lb lined bulk box'],
      ['t_neck_broth_pct', '$4 per quart bone broth production'],
      ['t_neck_no_back_pct', 'Do not want back ($0)']
    ],
    t_backs: [
      ['t_backs_bulk_pct', '$2 per ~30-lb lined bulk box'],
      ['t_backs_broth_pct', '$4 per quart bone broth production'],
      ['t_backs_no_back_pct', 'Do not want back ($0)']
    ]
  };
  var BONE_PCT_KEYS = Object.keys(BONE_OPTIONS).reduce(function (all, group) {
    return all.concat(BONE_OPTIONS[group].map(function (option) { return option[0]; }));
  }, []);
  // Boneless thighs deboned for retail pack (# of birds).
  var THIGH_SPLIT_KEYS = ['b_thighs_retail', 't_thighs_retail'];
  // Every numeric key in the contract (counts, percentages, retail pack fields).
  var NUMBER_KEYS = [].concat(
    BROILER_PRIMARY, BROILER_SERVICE, TURKEY_PRIMARY, TURKEY_SERVICE,
    THIGH_SPLIT_KEYS, PCT_KEYS, BONE_PCT_KEYS, ORGAN_PCT_KEYS
  );

  var EDIT_SENT_MESSAGE = 'Edit request sent — awaiting manager approval';

  // ---------------------------------------------------------------- dom refs
  var form = document.getElementById('cutSheetForm');
  var el = function (id) { return document.getElementById(id); };

  // Current UI state (not persisted as its own key; species lives in answers).
  var speciesState = 'broiler';
  var editingIndex = -1;   // index into the records array while editing
  var editingLocalId = null;
  var flushing = false;

  // ---------------------------------------------------------------- utilities
  function now() { return new Date().toISOString(); }

  // UUID v4. Supabase generates no id for anon inserts (no RETURNING), so the
  // client supplies one and keeps it as the local record's submission_id.
  function uuidv4() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    // Fallback for older browsers / non-secure contexts.
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0;
      var v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Coerce anything into a non-negative integer (validation rejects bad input
  // separately; this is just for building the JSON payload).
  function toCount(value) {
    var n = parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function load(key, fallback) {
    try {
      var raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function save(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      showStatus('This browser could not save locally. Check storage settings.', 'error');
      return false;
    }
  }

  function loadRecords() {
    var records = load(STORE_RECORDS, []);
    return Array.isArray(records) ? records : [];
  }

  function saveRecords(records) { save(STORE_RECORDS, records); }

  // After a successful sync the server is the source of truth. Drop the most
  // sensitive client-side copies (phone, free-text notes, sent proposals) so
  // they do not persist indefinitely in localStorage.
  function scrubSyncedRecord(localId) {
    var records = loadRecords();
    records.forEach(function (r) {
      if (r.local_id !== localId) return;
      if (r.answers) {
        delete r.answers.contact_phone;
        delete r.answers.custom_label_notes;
        delete r.answers.notes;
      }
      delete r.proposed_answers;
      r.notes = '';
      r.edit_notes = '';
      r.last_error = '';
    });
    saveRecords(records);
  }

  function loadQueue() {
    var queue = load(STORE_QUEUE, []);
    return Array.isArray(queue) ? queue : [];
  }

  function saveQueue(queue) { save(STORE_QUEUE, queue); }

  function config() {
    return window.RBF_CUTSHEET_CONFIG || { SUPABASE_URL: '', SUPABASE_ANON_KEY: '' };
  }

  function configReady() {
    var c = config();
    return !!(c.SUPABASE_URL && c.SUPABASE_ANON_KEY);
  }

  function showStatus(message, kind) {
    var box = el('statusMessage');
    if (!box) return;
    box.hidden = false;
    box.className = 'notice notice-' + (kind || 'info');
    box.textContent = message;
  }

  function hideStatus() {
    var box = el('statusMessage');
    if (box) { box.hidden = true; box.textContent = ''; }
  }

  // --------------------------------------------------------- answer assembly
  // Build a COMPLETE answers object: every key from the contract is present,
  // with neutral defaults for the species that is not currently selected.
  function defaultAnswers(species) {
    var a = {
      farm_name: '',
      contact_phone: '',
      slaughter_date: '',
      species: species,
      approx_birds: 0,
      custom_labels: false,
      custom_label_notes: '',
      notes: ''
    };
    NUMBER_KEYS.forEach(function (key) { a[key] = 0; });
    ORGAN_PCT_KEYS.forEach(function (key) { a[key] = 0; });
    BONE_PCT_KEYS.forEach(function (key) { a[key] = 0; });

    // Broiler full-cut wing style and turkey full-cut option defaults.
    a.b_wing_style = 'split';
    a.t_breast_pack = 1;
    a.t_bone = 'bone_in';
    a.t_skin = 'skin_on';
    a.t_wings_pack = 2;
    a.t_thighs_pack = 2;
    a.t_legs_pack = 2;
    return a;
  }

  function buildAnswers() {
    var species = speciesState;
    var a = defaultAnswers(species);
    var prefix = species[0]; // 'b' or 't'

    a.farm_name = el('farm_name').value.trim();
    a.contact_phone = el('contact_phone').value.trim();
    a.slaughter_date = el('slaughter_date').value;
    a.approx_birds = toCount(el('approx_birds').value);
    a.custom_labels = el('custom_labels').checked;
    a.custom_label_notes = el('custom_label_notes').value.trim();
    a.notes = el('notes').value.trim();

    // Count fields. An unchecked multi-select contributes zero even if a
    // number was left in the box before it was unchecked.
    document.querySelectorAll('[data-count]').forEach(function (input) {
      var key = input.getAttribute('data-count');
      if (key.charAt(0) !== prefix) return; // other species -> neutral default
      var toggle = document.querySelector('[data-toggle="' + key + '"]');
      a[key] = (toggle && !toggle.checked) ? 0 : toCount(input.value);
    });

    // Broiler full-cut wing styles (split 12-pk or whole 6-pk).
    if (species === 'broiler') {
      a.b_wing_style = el('b_wing_style').value === 'whole' ? 'whole' : 'split';
    }

    // Turkey full-cut options (only meaningful for turkeys).
    if (species === 'turkey') {
      a.t_breast_pack = toCount(el('t_breast_pack').value) || 1;
      a.t_bone = el('t_bone').value || 'bone_in';
      a.t_skin = el('t_skin').value || 'skin_on';
      a.t_wings_pack = toCount(el('t_wings_pack').value) || 2;
      a.t_thighs_pack = toCount(el('t_thighs_pack').value) || 2;
      a.t_legs_pack = toCount(el('t_legs_pack').value) || 2;
    }
    return a;
  }

  // ---------------------------------------------------------------- validate
  function countLabel(input) {
    var key = input.getAttribute('data-count');
    var toggle = document.querySelector('[data-toggle="' + key + '"]');
    if (toggle) return toggle.parentNode.textContent.trim();
    return input.getAttribute('aria-label') || key;
  }

  function validate() {
    var errors = [];
    var warnings = [];
    var a = buildAnswers();
    var prefix = speciesState[0];

    if (!a.farm_name) errors.push('Farm name is required.');
    if (!a.contact_phone) errors.push('Contact phone is required.');
    if (!a.slaughter_date) errors.push('Slaughter date is required.');

    var approxRaw = el('approx_birds').value.trim();
    if (approxRaw === '' || !/^\d+$/.test(approxRaw)) {
      errors.push('Approx. birds must be a non-negative whole number.');
    }

    // All enabled count inputs in the active species, plus retail pack inputs.
    document.querySelectorAll('[data-count]').forEach(function (input) {
      var key = input.getAttribute('data-count');
      if (key.charAt(0) !== prefix) return;
      var toggle = document.querySelector('[data-toggle="' + key + '"]');
      if (toggle && !toggle.checked) return;
      var raw = input.value.trim();
      if (raw !== '' && !/^\d+$/.test(raw)) {
        errors.push(countLabel(input) + ' must be a non-negative whole number.');
      }
    });
    PCT_KEYS.concat(BONE_PCT_KEYS, ORGAN_PCT_KEYS).forEach(function (key) {
      if (key.charAt(0) !== prefix) return;
      var value = a[key];
      if (value < 0 || value > 100) {
        errors.push(key.replace(/_/g, ' ') + ' must be a percentage from 0 to 100.');
      }
    });

    // At least one bird must be accounted for in the visible species section.
    var birdKeys = speciesState === 'broiler'
      ? BROILER_PRIMARY.concat(BROILER_SERVICE)
      : TURKEY_PRIMARY.concat(TURKEY_SERVICE);
    if (!birdKeys.some(function (key) { return a[key] > 0; })) {
      errors.push('Enter at least one bird count for the selected bird type.');
    }

    // Non-blocking: compare primary bird buckets with approx_birds.
    var primary = speciesState === 'broiler' ? BROILER_PRIMARY : TURKEY_PRIMARY;
    var sum = primary.reduce(function (total, key) { return total + (a[key] || 0); }, 0);
    if (sum !== a.approx_birds) {
      warnings.push('Primary cut birds add up to ' + sum + ' but approx. birds is ' +
        a.approx_birds + '. Please double-check — this is only a warning.');
    }
    var pctSum = PCT_KEYS.filter(function (k) { return k.charAt(0) === prefix; })
      .reduce(function (total, k) { return total + (a[k] || 0); }, 0);
    if (pctSum > 100) {
      warnings.push('Ground/sausage percentages add up to ' + pctSum +
        '% — please double-check, this is only a warning.');
    }
    Object.keys(BONE_OPTIONS).forEach(function (group) {
      if (group.charAt(0) !== prefix) return;
      var partSum = BONE_OPTIONS[group].reduce(function (total, option) {
        return total + (a[option[0]] || 0);
      }, 0);
      if (partSum > 100) {
        warnings.push(group.slice(2) + ' percentages add up to ' + partSum +
          '% — please double-check, this is only a warning.');
      }
    });
    Object.keys(ORGAN_OPTIONS).forEach(function (group) {
      if (group.charAt(0) !== prefix) return;
      var organSum = ORGAN_OPTIONS[group].reduce(function (total, option) {
        return total + (a[option[0]] || 0);
      }, 0);
      if (organSum > 100) {
        warnings.push(group.slice(2) + ' percentages add up to ' + organSum +
          '% — please double-check, this is only a warning.');
      }
    });
    if (a.custom_labels && !a.custom_label_notes) {
      warnings.push('Custom labels are on but no label notes were entered. Labels must be physically supplied to CPS.');
    }

    return { errors: errors, warnings: warnings, answers: a };
  }

  function renderWarnings(warnings) {
    var box = el('warningBox');
    if (!warnings.length) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    box.hidden = false;
    box.innerHTML = '<strong>Please check:</strong><ul>' + warnings.map(function (w) {
      return '<li>' + escapeHtml(w) + '</li>';
    }).join('') + '</ul>';
  }

  function renderErrors(errors) {
    var box = el('errorSummary');
    if (!errors.length) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    box.hidden = false;
    box.innerHTML = '<strong>Fix these before submitting:</strong><ul>' + errors.map(function (e) {
      return '<li>' + escapeHtml(e) + '</li>';
    }).join('') + '</ul>';
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // Live, non-blocking bucket check while typing.
  function updateBucketWarning() {
    var a = buildAnswers();
    var primary = speciesState === 'broiler' ? BROILER_PRIMARY : TURKEY_PRIMARY;
    var sum = primary.reduce(function (total, key) { return total + (a[key] || 0); }, 0);
    if (a.approx_birds > 0 && sum !== a.approx_birds) {
      renderWarnings(['Primary cut birds add up to ' + sum + ' but approx. birds is ' +
        a.approx_birds + '. Please double-check — this is only a warning.']);
    } else {
      renderWarnings([]);
    }
  }

  // --------------------------------------------------------------- form state
  function setSpecies(species) {
    speciesState = species === 'turkey' ? 'turkey' : 'broiler';
    document.querySelectorAll('.seg-btn').forEach(function (btn) {
      var active = btn.getAttribute('data-species') === speciesState;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    el('broilerSection').hidden = speciesState !== 'broiler';
    el('turkeySection').hidden = speciesState !== 'turkey';
    updateBucketWarning();
  }

  function updateRowVisual(toggle) {
    var row = toggle.closest('.choice-row');
    if (row) row.classList.toggle('is-off', !toggle.checked);
  }

  function setSelect(id, value) {
    var node = el(id);
    if (node) node.value = String(value);
  }

  // Load a full answers object into the form (used for drafts and edits).
  function fillForm(a) {
    a = a || {};
    el('farm_name').value = a.farm_name || '';
    el('contact_phone').value = a.contact_phone || '';
    el('slaughter_date').value = a.slaughter_date || '';
    el('approx_birds').value = a.approx_birds > 0 ? String(a.approx_birds) : '';
    el('custom_labels').checked = !!a.custom_labels;
    el('customLabelNotesWrap').hidden = !a.custom_labels;
    el('custom_label_notes').value = a.custom_label_notes || '';
    el('notes').value = a.notes || '';
    el('editReason').value = '';

    document.querySelectorAll('[data-count]').forEach(function (input) {
      var key = input.getAttribute('data-count');
      var n = Math.max(0, Number(a[key]) || 0);
      input.value = n > 0 ? String(n) : '';
      var toggle = document.querySelector('[data-toggle="' + key + '"]');
      if (toggle) {
        toggle.checked = n > 0;
        updateRowVisual(toggle);
      }
    });

    setSelect('b_wing_style', a.b_wing_style === 'whole' ? 'whole' : 'split');
    setSelect('t_breast_pack', a.t_breast_pack === 2 ? 2 : 1);
    setSelect('t_bone', a.t_bone === 'boneless' ? 'boneless' : 'bone_in');
    setSelect('t_skin', a.t_skin === 'skinless' ? 'skinless' : 'skin_on');
    setSelect('t_wings_pack', Number(a.t_wings_pack) === 4 ? 4 : 2);
    setSelect('t_thighs_pack', Number(a.t_thighs_pack) === 4 ? 4 : 2);
    setSelect('t_legs_pack', Number(a.t_legs_pack) === 4 ? 4 : 2);

    setSpecies(a.species === 'turkey' ? 'turkey' : 'broiler');
  }

  function clearForm() {
    form.reset();
    editingIndex = -1;
    editingLocalId = null;
    el('editBanner').hidden = true;
    el('editReason').value = '';
    el('formHeading').textContent = 'New cut sheet';
    el('submitBtn').textContent = 'Submit cut sheet';
    el('cancelEditBtn').hidden = true;
    document.querySelectorAll('[data-toggle]').forEach(updateRowVisual);
    el('customLabelNotesWrap').hidden = true;
    renderErrors([]);
    renderWarnings([]);
    setSpecies('broiler');
  }

  // A draft is only kept for NEW sheets, never while editing a saved record.
  function saveDraft() {
    if (editingLocalId) return;
    save(STORE_DRAFT, { answers: buildAnswers(), saved_at: now() });
  }

  function clearDraft() {
    try { window.localStorage.removeItem(STORE_DRAFT); } catch (e) { /* ignore */ }
  }

  function restoreDraft() {
    var draft = load(STORE_DRAFT, null);
    if (draft && draft.answers) fillForm(draft.answers);
  }

  // -------------------------------------------------------------- REST calls
  function baseUrl() {
    return String(config().SUPABASE_URL || '').replace(/\/+$/, '');
  }

  // Both client POSTs are plain inserts with these three headers only.
  // NO `Prefer` header: anon has no SELECT privilege, so RETURNING fails.
  // NO `resolution=merge-duplicates`: upserts need SELECT/UPDATE grants that
  // anon must not have; the unique (farm, date, species) constraint rejects
  // duplicate submissions instead.
  function authHeaders() {
    var key = config().SUPABASE_ANON_KEY;
    return {
      'apikey': key,
      'Authorization': 'Bearer ' + key,
      'Content-Type': 'application/json'
    };
  }

  // POST {URL}/rest/v1/cutsheet_submissions — exact body from CONTRACT.md.
  // The id and all header columns are sent explicitly by the client.
  async function createSubmission(id, answers) {
    var response = await fetch(baseUrl() + '/rest/v1/cutsheet_submissions', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify([{
        id: id,
        farm_name: answers.farm_name,
        contact_phone: answers.contact_phone,
        slaughter_date: answers.slaughter_date,
        species: answers.species,
        approx_birds: answers.approx_birds,
        custom_labels: answers.custom_labels,
        custom_label_notes: answers.custom_label_notes,
        notes: answers.notes,
        answers: answers
      }])
    });
    if (!response.ok) {
      var detail = await response.text().catch(function () { return ''; });
      // Raw server bodies go to the console only, never to the user.
      console.error('Submission failed (HTTP ' + response.status + ')', detail);
      var err = new Error('Submission failed (HTTP ' + response.status + '). Please try again.');
      // A duplicate farm/date/species is rejected by the DB unique constraint.
      // Mark it so the queue can stop retrying a request that can never work.
      if (response.status === 409 || /23505/.test(detail)) err.duplicate = true;
      throw err;
    }
  }

  // POST {URL}/rest/v1/cutsheet_edit_requests — a proposal, never an overwrite.
  // The edit request also needs its own client-generated UUID as `id`.
  async function sendEditRequest(id, submissionId, proposedAnswers, notes) {
    var response = await fetch(baseUrl() + '/rest/v1/cutsheet_edit_requests', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify([{
        id: id,
        submission_id: submissionId,
        proposed_answers: proposedAnswers,
        notes: notes || ''
      }])
    });
    if (!response.ok) {
      var detail = await response.text().catch(function () { return ''; });
      console.error('Edit request failed (HTTP ' + response.status + ')', detail);
      throw new Error('Edit request failed (HTTP ' + response.status + '). Please try again.');
    }
  }

  // --------------------------------------------------------------- queue sync
  function updateSyncBar() {
    var queued = loadQueue().length;
    var online = navigator.onLine !== false;
    el('syncText').textContent = !online
      ? 'Offline — ' + queued + ' item(s) saved on this device'
      : (queued ? queued + ' item(s) waiting to sync' : 'All changes synced');
  }

  function enqueue(op) {
    var queue = loadQueue();
    op.op_id = op.op_id || uuidv4();
    // Stable UUID used as the inserted row's `id`. Generated once so retries
    // reuse the same id (for edits, this is the edit request's own UUID).
    op.request_id = op.request_id || uuidv4();
    op.created_at = op.created_at || now();
    // Re-enqueued operations keep their retry count; do not reset it here.
    if (typeof op.attempts !== 'number') op.attempts = 0;
    queue.push(op);
    saveQueue(queue);
    updateSyncBar();
  }

  function findRecord(localId) {
    return loadRecords().filter(function (r) { return r.local_id === localId; })[0] || null;
  }

  function patchRecord(localId, changes) {
    var records = loadRecords();
    records.forEach(function (r) {
      if (r.local_id === localId) {
        Object.keys(changes).forEach(function (key) { r[key] = changes[key]; });
        r.updated_at = now();
      }
    });
    saveRecords(records);
  }

  // Process the queue in order. Stop at the first failure and try the rest on
  // the next tick (online event, timer, or Sync now button).
  async function flushQueue() {
    if (flushing) return;
    if (!navigator.onLine || !configReady()) { updateSyncBar(); return; }
    var queue = loadQueue();
    if (!queue.length) { updateSyncBar(); return; }

    flushing = true;
    var remaining = [];
    for (var i = 0; i < queue.length; i++) {
      var op = queue[i];
      // Terminal errors stay in the queue as a record of unsent work, but are
      // not retried on every tick.
      if (op.state === 'error') { remaining.push(op); continue; }
      var record = findRecord(op.record_local_id);
      if (!record) {
        // Never silently drop an orphaned operation. Keep it with an error
        // state so the work and its payload remain on this device.
        op.state = 'error';
        op.reason = 'orphaned';
        op.last_error = 'The related cut sheet is missing on this device.';
        remaining.push(op);
        continue;
      }
      try {
        if (op.type === 'create') {
          // The client-generated UUID is both the local id and the server id.
          await createSubmission(op.request_id, op.answers);
          patchRecord(op.record_local_id, {
            submission_id: op.request_id,
            sync_status: 'synced'
          });
          scrubSyncedRecord(op.record_local_id);
        } else if (op.type === 'edit') {
          await sendEditRequest(op.request_id, op.submission_id, op.answers, op.notes);
          patchRecord(op.record_local_id, {
            edit_status: 'pending',
            edit_request_id: op.request_id,
            proposed_answers: op.answers,
            edit_notes: op.notes || ''
          });
          scrubSyncedRecord(op.record_local_id);
        }
      } catch (err) {
        // Duplicate sheets are a permanent rejection, not a transient failure:
        // drop the operation and flag the record instead of retrying forever.
        if (err && err.duplicate && op.type === 'create') {
          patchRecord(op.record_local_id, {
            sync_status: 'duplicate',
            last_error: String((err && err.message) || err)
          });
          showStatus('A cut sheet for that farm, date and species is already on file — this duplicate was not submitted.', 'warn');
          continue;
        }
        op.attempts = (op.attempts || 0) + 1;
        op.last_error = String((err && err.message) || err);
        if (op.attempts >= MAX_ATTEMPTS) {
          // Keep the operation (and its payload) for the user, but stop
          // hammering the API with a request that keeps failing.
          op.state = 'error';
          op.last_error = 'Gave up after ' + op.attempts + ' attempts: ' + op.last_error;
          if (op.type === 'edit') {
            patchRecord(op.record_local_id, { edit_status: 'error', last_error: op.last_error });
          } else {
            patchRecord(op.record_local_id, { sync_status: 'error', last_error: op.last_error });
          }
        }
        remaining.push(op);
        // Keep everything after the failed operation for the next attempt.
        remaining = remaining.concat(queue.slice(i + 1));
        break;
      }
    }
    saveQueue(remaining);
    flushing = false;
    updateSyncBar();
    renderRecent();
  }

  // ------------------------------------------------------------ recent list
  function renderRecent() {
    var records = loadRecords();
    var list = el('recentList');
    if (!records.length) {
      list.innerHTML = '<p class="empty">No cut sheets yet. Submit one above and it will appear here.</p>';
      return;
    }
    list.innerHTML = records.map(function (rec, index) {
      var a = rec.answers || {};
      var badges = [];
      if (rec.sync_status === 'duplicate') {
        badges.push('<span class="badge badge-wait">Duplicate — not submitted</span>');
      } else if (rec.sync_status === 'error' || rec.edit_status === 'error') {
        badges.push('<span class="badge badge-wait">Sync error — saved on this device</span>');
      } else if (rec.sync_status !== 'synced') {
        badges.push('<span class="badge badge-wait">Not submitted yet — queued</span>');
      }
      if (rec.edit_status === 'pending') {
        badges.push('<span class="badge badge-pending">' + escapeHtml(EDIT_SENT_MESSAGE) + '</span>');
      }
      return '' +
        '<article class="recent-item">' +
          '<div>' +
            '<div class="recent-name">' + escapeHtml(a.farm_name || 'Unnamed farm') + '</div>' +
            '<div class="recent-meta">' +
              escapeHtml(a.slaughter_date || 'no date') + ' · ' +
              (a.species === 'turkey' ? 'Turkey' : 'Broiler') + ' · ' +
              escapeHtml(a.approx_birds || 0) + ' birds' +
            '</div>' +
            (badges.length ? '<div class="recent-badges">' + badges.join('') + '</div>' : '') +
          '</div>' +
          '<button type="button" class="btn btn-sm" data-action="edit" data-index="' + index + '">Edit</button>' +
        '</article>';
    }).join('');
  }

  function startEdit(index) {
    var rec = loadRecords()[index];
    if (!rec) return;
    editingIndex = index;
    editingLocalId = rec.local_id;
    var source = rec.proposed_answers || rec.answers || {};
    fillForm(source);
    el('editBanner').hidden = false;
    el('editBannerText').textContent =
      (rec.answers && rec.answers.farm_name ? rec.answers.farm_name : 'Unnamed farm') +
      ' · ' + ((rec.answers && rec.answers.slaughter_date) || 'no date');
    el('editReason').value = rec.edit_notes || '';
    el('formHeading').textContent = 'Edit cut sheet';
    el('submitBtn').textContent = 'Send edit request';
    el('cancelEditBtn').hidden = false;
    hideStatus();
    renderErrors([]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // --------------------------------------------------------------- submit
  function submitForm() {
    var result = validate();
    renderWarnings(result.warnings);
    renderErrors(result.errors);
    if (result.errors.length) return;

    if (editingLocalId) {
      var record = loadRecords()[editingIndex];
      if (!record) { clearForm(); return; }
      var reason = el('editReason').value.trim();

      if (record.submission_id) {
        // The original exists on the server: send a proposal, never an update.
        enqueue({
          type: 'edit',
          record_local_id: record.local_id,
          submission_id: record.submission_id,
          answers: result.answers,
          notes: reason
        });
        patchRecord(record.local_id, {
          edit_status: 'pending',
          proposed_answers: result.answers,
          edit_notes: reason
        });
        showStatus(EDIT_SENT_MESSAGE + (navigator.onLine === false
          ? ' It will be sent when you are back online.' : ''), 'success');
      } else {
        // Not on the server yet: fix (or recreate) the queued create locally.
        patchRecord(record.local_id, { answers: result.answers, sync_status: 'queued' });
        var queue = loadQueue();
        var found = false;
        queue.forEach(function (op) {
          if (op.record_local_id === record.local_id && op.type === 'create') {
            op.answers = result.answers;
            // An explicit re-submit clears a terminal error, but the attempt
            // count is preserved so retries stay capped.
            op.state = null;
            op.reason = null;
            op.last_error = '';
            found = true;
          }
        });
        if (!found) {
          // e.g. a previous duplicate submission was dropped from the queue
          queue.push({
            op_id: uuidv4(),
            request_id: record.local_id,
            type: 'create',
            record_local_id: record.local_id,
            answers: result.answers,
            created_at: now(),
            attempts: 0
          });
        }
        saveQueue(queue);
        updateSyncBar();
        showStatus('Cut sheet updated on this device. It will be submitted when online.', 'info');
      }
      clearForm();
      clearDraft();
      renderRecent();
      updateSyncBar();
      flushQueue();
      return;
    }

    // New submission: always store locally first, then queue the POST.
    var rec = {
      local_id: uuidv4(),
      submission_id: null,
      species: result.answers.species,
      answers: result.answers,
      created_at: now(),
      updated_at: now(),
      sync_status: 'queued',
      edit_status: 'none',
      proposed_answers: null,
      edit_notes: ''
    };
    var records = loadRecords();
    records.unshift(rec);
    saveRecords(records);

    enqueue({
      type: 'create',
      record_local_id: rec.local_id,
      request_id: rec.local_id, // client-generated UUID v4 is the submission id
      answers: result.answers
    });

    showStatus(navigator.onLine === false
      ? 'Cut sheet saved on this device. It will be submitted when you are back online.'
      : 'Cut sheet saved. Submitting now…', 'info');
    clearForm();
    clearDraft();
    renderRecent();
    updateSyncBar();
    flushQueue();
  }

  // ------------------------------------------------------------------ events
  form.addEventListener('submit', function (event) {
    event.preventDefault();
    submitForm();
  });

  form.addEventListener('input', onFormChange);
  form.addEventListener('change', onFormChange);

  function onFormChange(event) {
    var target = event.target;

    if (target.hasAttribute && target.hasAttribute('data-toggle')) {
      var key = target.getAttribute('data-toggle');
      var input = document.querySelector('[data-count="' + key + '"]');
      if (input && !target.checked) input.value = '';
      updateRowVisual(target);
    } else if (target.hasAttribute && target.hasAttribute('data-count')) {
      // Typing a number auto-selects the row; clearing unselects it.
      var key2 = target.getAttribute('data-count');
      var toggle = document.querySelector('[data-toggle="' + key2 + '"]');
      if (toggle && toggle.checked !== (toCount(target.value) > 0)) {
        toggle.checked = toCount(target.value) > 0;
        updateRowVisual(toggle);
      }
    } else if (target.id === 'custom_labels') {
      el('customLabelNotesWrap').hidden = !target.checked;
    }

    updateBucketWarning();
    saveDraft();
  }

  document.querySelectorAll('.seg-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      setSpecies(btn.getAttribute('data-species'));
      saveDraft();
    });
  });

  el('cancelEditBtn').addEventListener('click', function () {
    clearForm();
    clearDraft();
    hideStatus();
  });

  el('syncNowBtn').addEventListener('click', async function () {
    if (!configReady()) {
      showStatus('Configuration missing — see config.example.js and README.md.', 'error');
      return;
    }
    if (!navigator.onLine) {
      showStatus('Still offline. Your sheets are saved on this device.', 'info');
      return;
    }
    var before = loadQueue().length;
    await flushQueue();
    showStatus(before === 0
      ? 'Nothing to sync — everything is up to date.'
      : (loadQueue().length ? 'Sync failed. Will retry automatically.' : 'Sync complete.'),
      loadQueue().length ? 'error' : 'success');
  });

  el('recentList').addEventListener('click', function (event) {
    var btn = event.target.closest('button[data-action="edit"]');
    if (btn) startEdit(Number(btn.getAttribute('data-index')));
  });

  window.addEventListener('online', function () { updateSyncBar(); flushQueue(); });
  window.addEventListener('offline', updateSyncBar);
  setInterval(function () { flushQueue(); }, RETRY_MS);

  // --------------------------------------------------------------- start-up
  function init() {
    if (!configReady()) {
      el('configWarning').hidden = false;
      el('configWarning').textContent =
        'Configuration missing: copy config.example.js to config.js and add your Supabase URL and anon key. ' +
        'You can still fill out sheets — they will be saved here and sent once configured.';
    }
    clearForm();
    restoreDraft();
    renderRecent();
    updateSyncBar();
    flushQueue();

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function (err) {
          console.warn('Service worker registration failed:', err);
        });
      });
    }
  }

  init();
})();
