/*
 * Chickentown ERP staff dashboard
 * ---------------------------------------------------------------
 * Plain JS, no build step and no third-party libraries.
 *
 * Data flow (all at runtime, straight from the browser to Supabase):
 *   - POST /auth/v1/token?grant_type=password  -> access_token (sessionStorage only)
 *   - GET  /rest/v1/cutsheet_submissions        -> list + detail answers
 *   - GET  /rest/v1/cutsheet_edit_requests      -> pending edits
 *   - POST /rest/v1/rpc/approve_cutsheet_edit
 *   - POST /rest/v1/rpc/reject_cutsheet_edit
 *
 * Staff never write submission data directly. The only writes are the two
 * approve/reject RPCs. The anon key is public by design; RLS enforces access.
 * Every value rendered below comes from JSONB `answers`; unknown or missing
 * keys are treated as 0 / false / 'bulk' exactly as CONTRACT.md requires.
 */
'use strict';

(function () {
  // ------------------------------------------------------------------ config
  var TOKEN_KEY = 'rbf_staff_access_token';
  var EMAIL_KEY = 'rbf_staff_email';

  var rawConfig = window.RBF_CUTSHEET_CONFIG || {};
  var SUPABASE_URL = String(rawConfig.SUPABASE_URL || '').replace(/\/+$/, '');
  var ANON_KEY = String(rawConfig.SUPABASE_ANON_KEY || '');

  var state = {
    submissions: [],      // all cut sheets fetched from the REST endpoint
    editRequests: [],     // pending edit requests
    pendingBySubmission: new Map(), // submission id -> pending edit count (per refresh)
    selectedFarm: '',     // '' means "All farms"
    current: null,        // submission currently open in detail view
    haccpLogs: [],        // HACCP sanitation logs, newest first
    progress: [],         // one running checklist row per cut sheet
    progressBySubmission: new Map(), // submission id -> progress row (per refresh)
    progressDrafts: {},   // unsaved edits, keyed by submission id
    progressUnavailable: false, // true if the progress table has not been migrated yet
    tempReadings: [],     // temperature readings in the selected range
    tempDevices: [],      // registered Dragino probes
    tempRangeTouched: false, // true once staff customise the temperature date range
    products: [],         // ERP SKU master (with template embedded)
    productGroups: [],    // product classification groups (VistaTrac-style)
    customers: [],        // production customers: producer code + logo asset
    labelTemplates: [],   // versioned ZPL templates
    labelAssets: [],      // logo ^GF snippets
    weighRows: [],        // weigh_trace rows for the current report filter
    selectedProductId: '',// product open in the label editor
    selectedGroupId: '',  // group open in the group editor
    selectedTemplateId: '',// template open in the label editor
    traceFrom: '',        // production report date filters (yyyy-mm-dd)
    traceTo: '',
    traceSku: '',
    traceLot: '',
    view: 'list'          // list | detail | edits | haccp | temp | labels | trace
  };

  // The sections of a cut sheet that staff track during the production week.
  // Blank = not started, WIP = in progress, DONE = complete. There is no checkbox:
  // the dropdown is the single source of truth for each section's status.
  var PROGRESS_ITEMS = [
    ['whole_birds', 'Whole birds'],
    ['half_birds', 'Half birds'],
    ['spatch_birds', 'Spatch birds'],
    ['quarter_cut_birds', 'Quarter cut birds'],
    ['full_cut_birds', 'Full cut birds'],
    ['deboning_services', 'Deboning services'],
    ['ground_product', 'Ground product'],
    ['organs', 'Organs'],
    ['bone_parts', 'Bone parts']
  ];

  // Sections backed by a bird count (or percentage of birds) on the cut
  // instructions. When every count for a section is 0, there is no work to
  // track and the row is voided. Ground product is voided at 0% allocation.
  // Organs and bone parts are never voided.
  var PROGRESS_COUNT_KEYS = {
    whole_birds: ['b_cut_whole', 't_whole_turkeys'],
    half_birds: ['b_cut_half'],
    spatch_birds: ['b_cut_spatch'],
    quarter_cut_birds: ['b_cut_quarter'],
    full_cut_birds: ['b_cut_full', 't_full_cut'],
    deboning_services: [
      'b_deboned_drumsticks', 'b_deboned_thighs', 'b_thighs_retail',
      't_deboned_drumsticks', 't_deboned_thighs', 't_thighs_retail'
    ],
    ground_product: ['b_ground_plain_pct', 't_ground_plain_pct']
  };

  function isVoidedSection(key, submission) {
    var keys = PROGRESS_COUNT_KEYS[key];
    if (!keys || !submission) return false;
    var total = 0;
    keys.forEach(function (answerKey) { total += num(submission.answers[answerKey]); });
    return total === 0;
  }

  var els = {};
  var toastTimer = null;

  // ---------------------------------------------------------- field metadata

  // Daily sanitation checklists transcribed from CPS/HACCP/PRPs.odt.
  var HACCP_TITLES = {
    pre_op: 'Pre-Operational Sanitation',
    operational: 'Operational Sanitation',
    post_op: 'Post-Operational Sanitation',
    corrective_action: 'Corrective Actions Log',
    calibration: 'Thermometer & Scale Calibration Logs',
    gf_sanitation: 'Establishment, Grounds, and Facilities Sanitation Log',
    ccp1b: 'CCP1B Antimicrobial Intervention & Fecal Inspection Log'
  };
  var INFREQUENT_TYPES = ['corrective_action', 'calibration', 'gf_sanitation', 'ccp1b'];
  var HACCP_OBJECTIVES = {
    pre_op: 'All equipment is disassembled, cleaned, and sanitized before production.',
    post_op: 'All equipment is disassembled, cleaned, and sanitized after production.',
    operational: 'Processing is performed under sanitary conditions to prevent direct and cross-contamination of the product.',
    gf_sanitation: 'Ensure establishment grounds and facilities are maintaining less-than-daily sanitation.'
  };
  var HACCP_CRITERIA = {
    ccp1b: [
      ['Critical Limit', 'Complete spray with 500ppm PAA, with even coverage in cavity and around carcass, after visual inspection for fecal matter/ingesta. Birds are sprayed after being rinsed & inspected on the overhead conveyor. Paws are inspected for fecal matter and cooled when bird racks are filled and moved into the fridge.'],
      ['Frequency', 'Spray and inspection performed for each bird, with logs and checks performed after each rack of birds is filled before entering cooler.'],
      ['Deviation', 'Re-spray batch and re-check control log']
    ]
  };
  // Processes are not checklist completions: any subset can apply on a given
  // day, so they are flagged 'optional' and excluded from the all-items check.
  var HACCP_PREOP_PROCESSES = [
    ['preop_process_slaughter', 'Slaughter', 'optional'],
    ['preop_process_post_processing', 'Post-Processing', 'optional'],
    ['preop_process_grinding', 'Grinding', 'optional'],
    ['preop_process_rte', 'RTE', 'optional'],
    ['preop_process_pet_treats', 'Pet Treats', 'optional']
  ];
  var HACCP_ITEMS = {
    pre_op: {
      general: [
        ['preop_organoleptic', 'Initial organoleptic inspection — no organic debris on surfaces or equipment; slaughter areas checked for pests'],
        ['preop_residue_wash', 'If residues found: detergent & hot-water wash completed'],
        ['preop_thermometer_calibration', 'Thermometer calibration checked (Mondays; N/A on other days)'],
        ['preop_sanitizer_concentration', 'Sanitizer concentrations verified with test strips (200 ppm bleach, 500 ppm PAA)'],
        ['preop_equipment_disassembly', 'Disassemblable equipment (grinders, mixers) taken apart for adequate sanitation'],
        ['preop_bleach_contact', 'Cold-water rinse, full bleach spray, ~2 minute contact time, cold-water rinse'],
        ['preop_equipment_reset', 'Disassembled equipment reset for production'],
        ['preop_final_inspection', 'Final organoleptic inspection before work begins'],
        ['preop_lockout_tagout', 'Lock-out/tag-out: equipment unplugged, conveyor breaker off, locked and tagged']
      ],
      specific: { 'Processes occurring today': HACCP_PREOP_PROCESSES }
    },
    post_op: [
      ['postop_debris_removed', 'Product debris removed; equipment requiring disassembly taken apart'],
      ['postop_pressure_wash', 'Equipment rinsed; soiled areas pressure-washed and scrubbed (scalder, plucker, bleeding cones, evisceration stations)'],
      ['postop_detergent_wash', 'Detergent & hot-water solution sprayed and scrubbed on equipment, surfaces and utensils'],
      ['postop_thorough_rinse', 'Equipment, surfaces and utensils rinsed thoroughly'],
      ['postop_bleach_contact', 'Bleach sanitizer applied with 2 minute contact time before final rinse'],
      ['postop_cold_rinse', 'Thorough cold-water rinse removes sanitizer residue'],
      ['postop_equipment_reset', 'Equipment reassembled and reset for the next shift'],
      ['postop_aprons', 'Aprons rinsed and bleached'],
      ['postop_final_inspection', 'Final organoleptic inspection completed']
    ],
    operational: {
      general: [
        ['op_sanitation', 'Sanitation and cleanliness of hands, arms, utensils, utensil dip cups, tools, cutting boards and work surfaces'],
        ['op_cross_contamination', 'Outer garments hung on racks and clean; re-entry hand wash, boot dip and apron hanging/replacement; hair/beard nets; no food or personal belongings'],
        ['op_pre_break', 'Pre-shift break: major solids removed; equipment disassembled or moved to fridge; surfaces water-rinsed and sanitized with 200 ppm bleach'],
        ['op_waste', 'Waste removed from processing areas as needed when bins are full'],
        ['op_allergen_control', 'Allergen-free products first, then allergens; color-coded storage and handling per Allergen Plan'],
        ['op_cooler', 'Fridge/freezer temps logged; condensate monitored; coolers clean with no/minimal debris; doors and handles washed/sanitized; racks covered'],
        ['op_packaging', 'Packaging materials protected from contamination in closed, sealable bins'],
        ['op_chemicals', 'Cleaning compounds, sanitizers and lubricants labeled and stored appropriately'],
        ['op_employee_health', 'Employees instructed to report health conditions that could contaminate product; symptoms monitored'],
        ['op_product_reconditioning', 'Product re-conditioning completed and logged with batch code']
      ],
      specific: {
        'Slaughter — CCP1B': [
          ['op_slaughter_dressing', 'Sanitary dressing adherence during vent opening and viscera separation'],
          ['op_paw_batches', 'Paw batches stored, rinsed and inspected for fecal contamination; condemned birds trigger disposal of associated batch'],
          ['op_multispecies', 'With a second species, cones, plucker, shackles and all surfaces/utensils washed between species'],
          ['op_temperature_monitoring', 'One indicator bird, organ and paw probed for continuous temperature recording during cooling (carcass 40°F/16 h; organs/paws 44°F/4 h)']
        ],
        'Debone / Further Processing / Ground Production': [
          ['op_product_identification', 'Cooler and floor whiteboards show batch # and producer ID; lids and covers labeled with product names'],
          ['op_post_processing_temp', 'Indicator piece from finished/deboned trays (higher risk of temperature rise) probed; product ≤60°F before re-cooling/freezing']
        ],
        'Bone Broth Production — CCP4B': [
          ['op_broth_separated', 'RTE zone separation maintained during broth production'],
          ['op_rte_sanitation', 'Secondary sanitation checks before each cook/pour stage (2 intervals)'],
          ['op_broth_sealed_transport', 'Transport into/out of RTE zone: individually sealed, boxed and covered with additional plastic layer'],
          ['op_rte_hotfill', 'Pour sequence checked separately from CCP4B: hot-fill → inversion → labeling → chilling'],
          ['op_broth_separated_storage', 'RTE broth stored separately from RTC in a designated, marked space']
        ],
        'Pet Treat Production [VDACS]': [
          ['op_pet_treat_separated', 'Pet treats spatially separated from USDA product; utensils/surfaces fully sanitized before USDA use'],
          ['op_pet_treat_sanitary', 'Pet treats produced under sanitary conditions; equipment washed and sanitized after each run']
        ]
      }
    }
  };
  HACCP_ITEMS.corrective_action = [
    ['ca_product', 'Product', 'text'],
    ['ca_lot', 'Lot #', 'text'],
    ['ca_deviation', 'Deviation', 'text'],
    ['ca_rca', 'Root cause analysis (RCA)', 'text'],
    ['ca_rca_solution', 'RCA solution', 'text'],
    ['ca_action', 'Corrective action taken', 'text']
  ];
  HACCP_ITEMS.calibration = [
    ['cal_kind', 'Instrument (thermometer or scale)', 'text'],
    ['cal_id', 'Instrument ID', 'text'],
    ['cal_reference', 'Reference reading / mass', 'text'],
    ['cal_test', 'Test reading', 'text'],
    ['cal_adjusted', 'Adjustment made (checked = yes)', 'bool']
  ];
  HACCP_ITEMS.gf_sanitation = [
    ['gf_walls_floor_ceiling', 'Walls, floor and ceiling sound and in good repair'],
    ['gf_cleanliness', 'Walls, floors, ceilings, drainage tracks, racks, bins and trays clean; no physical contamination risks'],
    ['gf_vermin', 'Doors, windows and outside openings prevent entrance of vermin'],
    ['gf_lighting', 'Lighting sufficient in production, storage, cleaning, hand-wash, locker and toilet areas'],
    ['gf_ventilation', 'Ventilation controls odors, vapors and condensation'],
    ['gf_plumbing', 'Plumbing removes waste properly (no backflow or standing water)'],
    ['gf_locker_toilet', 'Locker room, toilet and sinks sanitary and in good repair'],
    ['gf_cooler_freezer', 'Freezer/refrigeration organized, labeled, off floor, clean'],
    ['gf_compost', 'Organic waste composted properly with sufficient carbon material']
  ];
  // CCP1B is a multi-row table rather than a fixed checklist.
  HACCP_ITEMS.ccp1b = [];
  var CCP_ROW_COUNT = 25;

  var HACCP_TYPES = ['pre_op', 'operational', 'post_op'];

  // Operations sections are gated by the process selectors on the Pre-Op log
  // for the same date. 'General' has no entry here and is always available.
  var HACCP_PROCESS_SECTIONS = {
    'Slaughter — CCP1B': ['preop_process_slaughter'],
    'Debone / Further Processing / Ground Production': [
      'preop_process_post_processing', 'preop_process_grinding'
    ],
    'Bone Broth Production — CCP4B': ['preop_process_rte'],
    'Pet Treat Production [VDACS]': ['preop_process_pet_treats']
  };

  // Labels mirror CONTRACT.md so the diff view reads like the paper form.
  var COMMON_KEYS = [
    'farm_name', 'contact_phone', 'slaughter_date', 'species', 'approx_birds',
    'custom_labels', 'custom_label_notes', 'notes'
  ];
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
  var BONE_PART_TITLES = {
    feet: 'Feet', neck: 'Necks', backs: 'Backs'
  };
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
  var ORGAN_TITLES = { livers: 'Livers', hearts: 'Hearts' };

  var BROILER_KEYS = [
    'b_cut_whole', 'b_cut_half', 'b_cut_spatch', 'b_cut_quarter', 'b_cut_full',
    'b_wing_style',
    'b_deboned_thighs', 'b_deboned_drumsticks', 'b_thighs_retail',
    'b_ground_plain_pct', 'b_sausage_hot_italian_pct',
    'b_sausage_sweet_italian_pct', 'b_sausage_breakfast_pct',
    'b_sausage_chorizo_pct', 'b_livers_packaging', 'b_livers_packs',
    'b_hearts_packaging', 'b_hearts_packs', 'b_feet', 'b_neck', 'b_stock_bag',
    'b_whole_leg'
  ];
  var TURKEY_KEYS = [
    't_whole_turkeys', 't_full_cut', 't_breast_pack', 't_bone', 't_skin',
    't_wings_pack', 't_thighs_pack', 't_legs_pack', 't_deboned_thighs',
    't_deboned_drumsticks', 't_thighs_retail', 't_ground_plain_pct',
    't_sausage_hot_italian_pct', 't_sausage_sweet_italian_pct',
    't_sausage_breakfast_pct', 't_sausage_chorizo_pct',
    't_livers_packaging', 't_hearts_packaging', 't_livers_packs',
    't_hearts_packs', 't_feet', 't_neck', 't_giblets'
  ];
  var KEY_ORDER = COMMON_KEYS.concat(BROILER_KEYS, TURKEY_KEYS, BONE_PCT_KEYS, ORGAN_PCT_KEYS);

  var KEY_LABELS = {
    farm_name: 'Farm name',
    contact_phone: 'Contact phone',
    slaughter_date: 'Slaughter date',
    species: 'Species',
    approx_birds: 'Approx birds',
    custom_labels: 'Custom labels required',
    custom_label_notes: 'Custom label text / instructions',
    notes: 'General notes',
    b_cut_whole: 'Whole birds',
    b_cut_half: 'Half birds',
    b_cut_spatch: 'Spatch-cocked birds',
    b_cut_quarter: 'Quarter cut birds',
    b_cut_full: 'Full cut birds',
    b_wing_style: 'Full cut wing style',
    b_deboned_drumsticks: 'Drumsticks deboned for grinding (birds)',
    b_deboned_thighs: 'Thighs deboned for grinding (birds)',
    b_thighs_retail: 'Thighs deboned for retail pack (birds)',
    b_ground_plain_pct: 'Plain ground chicken (% of birds)',
    b_sausage_hot_italian_pct: 'Hot Italian sausage (% of birds)',
    b_sausage_sweet_italian_pct: 'Sweet Italian sausage (% of birds)',
    b_sausage_breakfast_pct: 'Breakfast sausage (% of birds)',
    b_sausage_chorizo_pct: 'Chorizo sausage (% of birds)',
    b_livers_packaging: 'Livers packaging',
    b_livers_packs: 'Liver packs',
    b_hearts_packaging: 'Hearts packaging',
    b_hearts_packs: 'Heart packs',
    b_whole_leg: 'Whole leg option (# birds)',
    b_feet: 'Feet',
    b_neck: 'Necks',
    b_stock_bag: 'Stock bags',
    t_whole_turkeys: 'Whole turkeys',
    t_full_cut: 'Full-cut turkeys',
    t_breast_pack: 'Breast packs per bird',
    t_bone: 'Bone option',
    t_skin: 'Skin option',
    t_wings_pack: 'Wing packs per bird',
    t_thighs_pack: 'Thigh packs per bird',
    t_legs_pack: 'Leg packs per bird',
    t_deboned_drumsticks: 'Drumsticks deboned for grinding (birds)',
    t_deboned_thighs: 'Thighs deboned for grinding (birds)',
    t_thighs_retail: 'Thighs deboned for retail pack (birds)',
    t_ground_plain_pct: 'Plain ground turkey (% of birds)',
    t_sausage_hot_italian_pct: 'Hot Italian sausage (% of birds)',
    t_sausage_sweet_italian_pct: 'Sweet Italian sausage (% of birds)',
    t_sausage_breakfast_pct: 'Breakfast sausage (% of birds)',
    t_sausage_chorizo_pct: 'Chorizo sausage (% of birds)',
    t_livers_packaging: 'Livers packaging',
    t_hearts_packaging: 'Hearts packaging',
    t_livers_packs: 'Liver packs',
    t_hearts_packs: 'Heart packs',
    t_feet: 'Feet',
    t_neck: 'Necks',
    t_giblets: 'Giblets'
  };
  Object.keys(BONE_OPTIONS).forEach(function (group) {
    BONE_OPTIONS[group].forEach(function (option) {
      KEY_LABELS[option[0]] = BONE_PART_TITLES[group.slice(2)] + ' — ' + option[1];
    });
  });
  Object.keys(ORGAN_OPTIONS).forEach(function (group) {
    ORGAN_OPTIONS[group].forEach(function (option) {
      KEY_LABELS[option[0]] = ORGAN_TITLES[group.slice(2)] + ' — ' + option[1];
    });
  });

  var NUMERIC_KEYS = new Set([
    'approx_birds',
    'b_cut_whole', 'b_cut_half', 'b_cut_spatch', 'b_cut_quarter', 'b_cut_full',
    'b_deboned_thighs', 'b_deboned_drumsticks', 'b_thighs_retail',
    'b_ground_plain_pct', 'b_sausage_hot_italian_pct',
    'b_sausage_sweet_italian_pct', 'b_sausage_breakfast_pct',
    'b_sausage_chorizo_pct', 'b_livers_packs', 'b_hearts_packs', 'b_whole_leg',
    't_whole_turkeys', 't_full_cut', 't_breast_pack', 't_wings_pack',
    't_thighs_pack', 't_legs_pack', 't_deboned_thighs', 't_deboned_drumsticks',
    't_thighs_retail', 't_ground_plain_pct', 't_sausage_hot_italian_pct',
    't_sausage_sweet_italian_pct', 't_sausage_breakfast_pct',
    't_sausage_chorizo_pct', 't_livers_packs',
    't_hearts_packs'
  ]);
  BONE_PCT_KEYS.forEach(function (key) { NUMERIC_KEYS.add(key); });
  ORGAN_PCT_KEYS.forEach(function (key) { NUMERIC_KEYS.add(key); });
  var PACKAGING_KEYS = new Set([
    'b_livers_packaging', 'b_hearts_packaging', 't_livers_packaging', 't_hearts_packaging'
  ]);
  var BONE_PART_KEYS = new Set([
    'b_feet', 'b_neck', 'b_stock_bag', 't_feet', 't_neck', 't_giblets'
  ]);
  var PER_BIRD_KEYS = new Set([
    't_breast_pack', 't_wings_pack', 't_thighs_pack', 't_legs_pack'
  ]);

  // -------------------------------------------------------------- tiny DOM lib
  // Data is always inserted with textContent — never innerHTML.
  function el(tag, attrs) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (value == null || value === false) return;
      if (key === 'text') node.textContent = String(value);
      else if (key === 'class') node.className = value;
      else if (key.indexOf('on') === 0 && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    });
    // Variadic + flattened children, so arrays of nodes (e.g. kv pairs) nest safely.
    function append(child) {
      if (child == null || child === false) return;
      if (Array.isArray(child)) { child.forEach(append); return; }
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    Array.prototype.slice.call(arguments, 2).forEach(append);
    return node;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function kv(label, value) {
    return [el('dt', { text: label }), el('dd', { text: value == null ? '—' : String(value) })];
  }

  function card(title, subtitle) {
    // Variadic children: every caller's blocks must render, not just the first.
    var children = Array.prototype.slice.call(arguments, 2);
    return el('section', { class: 'card' }, [
      el('h3', {}, [
        el('span', { text: title }),
        subtitle ? el('span', { class: 'card-subtitle', text: subtitle }) : null
      ])
    ].concat(children));
  }

  function makeTable(headers, rows, extraClass) {
    var table = el('table', { class: 'data-table compact' + (extraClass ? ' ' + extraClass : '') });
    table.append(el('thead', {}, el('tr', {}, headers.map(function (h) {
      return el('th', { text: h });
    }))));
    var tbody = el('tbody');
    rows.forEach(function (row) {
      var cells = Array.isArray(row) ? row : row.cells;
      var tr = el('tr', row.className ? { class: row.className } : {});
      cells.forEach(function (cell) {
        tr.append(el('td', {}, cell instanceof Node ? cell : String(cell == null ? '—' : cell)));
      });
      tbody.append(tr);
    });
    table.append(tbody);
    return el('div', { class: 'table-wrap' }, table);
  }

  // ------------------------------------------------------------- value utils
  function num(value) {
    var n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  function str(value) {
    return value == null ? '' : String(value);
  }
  // Producer codes are appended to the date-based lot code (YYDDD-CODE).
  var PRODUCER_CODES = {
    'maranatha farms': '101',
    'pamplin poultry': '100'
  };

  // Slaughter date -> processing lot code in YYDDD form (2026-12-07 -> 26341),
  // with the producer code appended when the farm has one.
  function producerCode(farmName) {
    var name = str(farmName).trim().toLowerCase();
    var match = state.customers.find(function (c) {
      return str(c.name).trim().toLowerCase() === name;
    });
    return match ? match.code : PRODUCER_CODES[name];
  }

  function julianLot(dateText, farmName) {
    var parts = str(dateText).split('-');
    if (parts.length !== 3) return '—';
    var year = Number(parts[0]);
    var month = Number(parts[1]);
    var day = Number(parts[2]);
    var utc = Date.UTC(year, month - 1, day);
    var parsed = new Date(utc);
    if (!year || !month || !day || parsed.getUTCFullYear() !== year ||
        parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return '—';
    var dayOfYear = Math.floor((utc - Date.UTC(year, 0, 0)) / 86400000);
    var base = String(year % 100).padStart(2, '0') + String(dayOfYear).padStart(3, '0');
    var code = producerCode(farmName);
    return code ? base + '-' + code : base;
  }
  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj || {}, key);
  }
  function parseAnswers(raw) {
    if (raw == null) return {};
    if (typeof raw === 'string') {
      try {
        var parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch (err) { return {}; }
    }
    return typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }
  function labelFor(key) {
    return KEY_LABELS[key] || humanize(key);
  }
  function humanize(key) {
    return str(key).split('_').map(function (word) {
      return word ? word.charAt(0).toUpperCase() + word.slice(1) : word;
    }).join(' ');
  }
  function speciesLabel(species) {
    if (species === 'broiler') return 'Broiler';
    if (species === 'turkey') return 'Turkey';
    return species ? str(species) : 'Unknown';
  }
  function statusClass(status) {
    var s = str(status).toLowerCase();
    if (s === 'pending' || s === 'pending_review' || s === 'edit_pending') return 'pending';
    if (s === 'approved') return 'approved';
    if (s === 'rejected') return 'rejected';
    return '';
  }

  // Contract defaults for keys that were never supplied by the client.
  function effectiveValue(key, answers) {
    if (hasOwn(answers, key)) return answers[key];
    if (NUMERIC_KEYS.has(key)) return 0;
    if (key === 'custom_labels') return false;
    if (PACKAGING_KEYS.has(key) || BONE_PART_KEYS.has(key)) return 'bulk';
    return '';
  }
  function formatPackaging(value) {
    var v = str(value).toLowerCase();
    if (v === 'retail') return 'RETAIL — 1-lb retail packs';
    if (v === 'bulk') return 'BULK — no-charge 10 lb+ bag';
    return str(value) || 'BULK — no-charge 10 lb+ bag';
  }
  function formatBonePart(value) {
    var v = str(value).trim();
    if (!v || v.toUpperCase() === 'BULK') {
      return 'BULK — remaining bones to no-charge bulk boxes (blank on paper)';
    }
    if (v.toUpperCase() === 'ALL') return 'ALL — pack each individually';
    if (/^\d+$/.test(v)) return v + (v === '1' ? ' pack' : ' packs');
    return v;
  }
  function displayValue(key, value) {
    if (key === 'custom_labels') return value ? 'Yes — labels must be supplied' : 'No';
    if (key === 'species') return speciesLabel(value);
    if (PACKAGING_KEYS.has(key)) return formatPackaging(value);
    if (BONE_PART_KEYS.has(key)) return formatBonePart(value);
    if (key === 't_bone') {
      return str(value).toLowerCase() === 'boneless' ? 'Boneless' : 'Bone-in';
    }
    if (key === 't_skin') {
      return str(value).toLowerCase() === 'skinless' ? 'Skinless' : 'Skin-on';
    }
    if (PER_BIRD_KEYS.has(key)) return num(value) + ' pack(s) per bird';
    if (value == null || value === '') return '—';
    return String(value);
  }
  function sameValue(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function submissionId(row) {
    return row.id != null ? row.id : (row.submission_id != null ? row.submission_id : row.cutsheet_id);
  }
  function requestId(row) {
    return row.id != null ? row.id : (row.request_id != null ? row.request_id : row.edit_request_id);
  }
  function requestSubmissionId(row) {
    return row.submission_id != null ? row.submission_id : (row.cutsheet_id != null ? row.cutsheet_id : row.submission);
  }
  function normalizeSubmission(row) {
    var answers = parseAnswers(row.answers);
    return {
      id: submissionId(row),
      raw: row,
      answers: answers,
      farm: str(row.farm_name) || str(answers.farm_name) || 'Unnamed farm',
      date: str(row.slaughter_date) || str(answers.slaughter_date),
      species: str(answers.species),
      status: row.status != null ? row.status : (answers.status != null ? answers.status : 'Submitted')
    };
  }

  // --------------------------------------------------------------- messaging
  function toast(message, kind) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.className = 'toast show' + (kind ? ' ' + kind : '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.className = 'toast'; }, 4200);
  }
  function showInline(element, message) {
    if (!element) return;
    element.textContent = message;
    element.classList.remove('hidden');
  }
  function hideInline(element) {
    if (element) element.classList.add('hidden');
  }

  // -------------------------------------------------------------------- auth
  // Some mobile browsers deny Web Storage (private mode / strict settings).
  // Keep the session in memory as a fallback so sign-in still works. Each tab
  // has its own token, so multiple staff sessions remain independent.
  var memorySession = {};
  function storeSet(key, value) {
    memorySession[key] = value;
    try { sessionStorage.setItem(key, value); } catch (e) { /* storage blocked */ }
  }
  function storeGet(key) {
    try {
      var value = sessionStorage.getItem(key);
      if (value) return value;
    } catch (e) { /* storage blocked */ }
    return memorySession[key] || null;
  }
  function storeRemove(key) {
    memorySession[key] = null;
    try { sessionStorage.removeItem(key); } catch (e) { /* storage blocked */ }
  }

  function signIn(email, password) {
    // Staff sign-in uses the anon apikey header; no Bearer token exists yet.
    return fetch(SUPABASE_URL + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email, password: password }),
      cache: 'no-store'
    }).then(function (res) { return readJson(res, false); }).then(function (data) {
      if (!data || !data.access_token) throw new Error('Sign-in did not return an access token.');
      // Token is per-tab: sessionStorage when allowed, memory otherwise.
      storeSet(TOKEN_KEY, data.access_token);
      storeSet(EMAIL_KEY, (data.user && data.user.email) || email);
      return data;
    });
  }

  function signOut(message) {
    // Best effort: end the server-side session before dropping the local one.
    // Fire the request, but never let a network failure block sign-out.
    var token = storeGet(TOKEN_KEY);
    if (token && SUPABASE_URL) {
      try {
        apiFetch(SUPABASE_URL + '/auth/v1/logout', { method: 'POST' })
          .catch(function () { /* logout is best effort only */ });
      } catch (e) { /* ignore — local sign-out still proceeds */ }
    }
    storeRemove(TOKEN_KEY);
    storeRemove(EMAIL_KEY);
    state.submissions = [];
    state.editRequests = [];
    state.haccpLogs = [];
    state.tempReadings = [];
    state.tempDevices = [];
    state.tempRangeTouched = false;
    state.products = [];
    state.labelTemplates = [];
    state.labelAssets = [];
    state.weighRows = [];
    state.selectedProductId = '';
    state.selectedTemplateId = '';
    state.pendingBySubmission = new Map();
    state.selectedFarm = '';
    state.current = null;
    els.appScreen.classList.add('hidden');
    els.loginScreen.classList.remove('hidden');
    if (message) toast(message, 'error');
  }

  function showApp() {
    els.loginScreen.classList.add('hidden');
    els.appScreen.classList.remove('hidden');
    els.signedInAs.textContent = storeGet(EMAIL_KEY) || 'Signed in';
    setView('list');
  }

  // ---------------------------------------------------------------- REST glue
  function apiFetch(url, options) {
    var opts = options || {};
    var token = storeGet(TOKEN_KEY);
    var headers = { apikey: ANON_KEY };
    if (token) headers.Authorization = 'Bearer ' + token;
    Object.keys(opts.headers || {}).forEach(function (k) { headers[k] = opts.headers[k]; });
    if (opts.body != null && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    return fetch(url, Object.assign({}, opts, { headers: headers, cache: 'no-store' }));
  }

  function readJson(res, handleAuth) {
    return res.text().then(function (text) {
      var data = null;
      try { data = text ? JSON.parse(text) : null; }
      catch (err) { data = text; }
      if (!res.ok) {
        if (handleAuth !== false && res.status === 401) {
          signOut('Session expired — please sign in again.');
        }
        // Raw Supabase bodies are diagnostic detail: log them, never display them.
        console.error('Supabase request failed (HTTP ' + res.status + ')', data);
        throw new Error('Request failed (HTTP ' + res.status + '). Please try again.');
      }
      return data;
    });
  }

  function fetchSubmissions() {
    // Top-level column is authoritative; JSON path is a fallback for older data.
    // Either way we also sort client-side, then filter by week.
    var base = SUPABASE_URL + '/rest/v1/cutsheet_submissions?select=*';
    return apiFetch(base + '&order=slaughter_date.desc').then(function (res) {
      if (!res.ok && res.status !== 401) {
        return apiFetch(base + '&order=answers->>slaughter_date.desc');
      }
      return res;
    }).then(function (res) { return readJson(res); }).then(function (rows) {
      if (!Array.isArray(rows)) throw new Error('Unexpected submissions response.');
      state.submissions = rows.map(normalizeSubmission).sort(function (a, b) {
        // Descending slaughter date; ties keep server order.
        return str(b.date).localeCompare(str(a.date));
      });
    });
  }

  function fetchEditRequests() {
    return apiFetch(SUPABASE_URL + '/rest/v1/cutsheet_edit_requests?select=*&status=eq.pending')
      .then(function (res) { return readJson(res); })
      .then(function (rows) {
        if (!Array.isArray(rows)) throw new Error('Unexpected edit requests response.');
        state.editRequests = rows.filter(function (r) { return str(r.status) === 'pending'; });
      });
  }

  function fetchHaccpLogs() {
    return apiFetch(SUPABASE_URL + '/rest/v1/haccp_logs?select=*&order=log_date.desc&limit=1000')
      .then(function (res) { return readJson(res); })
      .then(function (rows) {
        if (!Array.isArray(rows)) throw new Error('Unexpected HACCP response.');
        state.haccpLogs = rows;
      });
  }

  function fetchProgress() {
    // A missing table (migration not applied yet) is an expected empty state,
    // not a failed refresh: the rail explains it instead of raising a toast.
    return apiFetch(SUPABASE_URL + '/rest/v1/cutsheet_progress?select=*')
      .then(function (res) {
        if (res.status === 400 || res.status === 404) {
          state.progress = [];
          state.progressBySubmission = new Map();
          state.progressUnavailable = true;
          return null;
        }
        return readJson(res).then(function (rows) {
          if (!Array.isArray(rows)) throw new Error('Unexpected checklist response.');
          state.progress = rows;
          state.progressBySubmission = new Map(rows.map(function (row) {
            return [String(row.submission_id), row];
          }));
          state.progressUnavailable = false;
        });
      })
      .catch(function () {
        state.progress = [];
        state.progressBySubmission = new Map();
        state.progressUnavailable = true;
        return null;
      });
  }

  // ERP reads tolerate a not-yet-applied migration the same way the checklist
  // does: an empty state, not a failed refresh.
  function fetchErpTable(path, onRows) {
    return apiFetch(SUPABASE_URL + '/rest/v1/' + path).then(function (res) {
      if (res.status === 400 || res.status === 404) { onRows([]); return null; }
      return readJson(res).then(function (rows) {
        if (!Array.isArray(rows)) throw new Error('Unexpected ERP response.');
        onRows(rows);
      });
    }).catch(function () { onRows([]); return null; });
  }

  function fetchErpMaster() {
    return Promise.all([
      fetchErpTable(
        'products?select=id,sku,name,species,description,ingredients,' +
        'target_net_g,tolerance_g,default_tare_g,units_per_case,label_template_id,is_active,' +
        'group_id,product_groups(name),' +
        'label_templates(id,name,zpl,version,is_approved,approved_by,approved_at)' +
        '&order=sku.asc',
        function (rows) { state.products = rows; }
      ),
      fetchErpTable(
        'customers?select=id,name,code,logo_asset_id&order=name.asc',
        function (rows) { state.customers = rows; }
      ),
      fetchErpTable(
        'product_groups?select=id,name&order=name.asc',
        function (rows) { state.productGroups = rows; }
      ),
      fetchErpTable(
        'label_templates?select=*&order=name.asc,version.desc',
        function (rows) { state.labelTemplates = rows; }
      ),
      fetchErpTable(
        'label_assets?select=*&order=name.asc',
        function (rows) { state.labelAssets = rows; }
      )
    ]);
  }

  function fetchWeighTrace() {
    var params = ['select=*', 'order=weighed_at.desc', 'limit=5000'];
    if (state.traceFrom) params.push('weighed_at=gte.' + encodeURIComponent(state.traceFrom + 'T00:00:00Z'));
    if (state.traceTo) params.push('weighed_at=lte.' + encodeURIComponent(state.traceTo + 'T23:59:59Z'));
    if (state.traceSku) params.push('sku=eq.' + encodeURIComponent(state.traceSku));
    if (state.traceLot) params.push('lot_code=eq.' + encodeURIComponent(state.traceLot));
    return fetchErpTable('weigh_trace?' + params.join('&'), function (rows) {
      state.weighRows = rows;
    });
  }

  function refreshAll() {
    var jobs = [
      { run: fetchSubmissions, what: 'submissions', errorEl: els.listError },
      { run: fetchEditRequests, what: 'pending edits', errorEl: els.editsError },
      { run: fetchHaccpLogs, what: 'HACCP logs', errorEl: els.haccpError },
      { run: fetchTempDevices, what: 'temperature probes', errorEl: els.tempError },
      { run: fetchTempReadings, what: 'temperature readings', errorEl: els.tempError },
      { run: fetchProgress, what: 'production checklists', errorEl: null },
      { run: fetchErpMaster, what: 'products and labels', errorEl: els.labelsError },
      { run: fetchWeighTrace, what: 'production logs', errorEl: els.traceError }
    ];
    return Promise.allSettled(jobs.map(function (job) { return job.run(); })).then(function (results) {
      results.forEach(function (result, index) {
        var job = jobs[index];
        if (result.status === 'rejected') {
          var message = 'Could not load ' + job.what + ': ' + result.reason.message;
          if (job.errorEl) showInline(job.errorEl, message);
          toast(message, 'error');
        } else if (job.errorEl === els.tempError) {
          // Both temperature reads must succeed before clearing a shared error.
          if (results[3].status === 'fulfilled' && results[4].status === 'fulfilled') {
            hideInline(els.tempError);
          }
        } else if (job.errorEl) {
          hideInline(job.errorEl);
        }
      });
      if (results[0].status === 'fulfilled') renderFarmPicker();
      if (results[1].status === 'fulfilled') renderEditBadge();
      if (results[3].status === 'fulfilled') renderTempDeviceOptions();
      renderHaccp();
      buildPendingCounts();
      renderList();
      if (state.view === 'edits') renderEdits();
      if (state.view === 'detail') renderDetail();
      if (state.view === 'temp') renderTemp();
      if (state.view === 'labels') renderLabels();
      if (state.view === 'trace') renderTrace();
    });
  }

  function callRpc(name, body, successMessage) {
    return apiFetch(SUPABASE_URL + '/rest/v1/rpc/' + name, {
      method: 'POST',
      body: JSON.stringify(body)
    }).then(function (res) { return readJson(res); }).then(function () {
      toast(successMessage, 'success');
      return refreshAll();
    });
  }

  // --------------------------------------------------------------- HACCP UI
  function haccpDateValue() {
    var value = str(els.haccpDate && els.haccpDate.value);
    if (value) return value;
    var parts = zonedParts(new Date());
    return parts ? zonedDate(parts) : '';
  }

  function haccpActive(date, type) {
    for (var i = 0; i < state.haccpLogs.length; i++) {
      var log = state.haccpLogs[i];
      if (log.log_date === date && log.log_type === type && log.status === 'submitted') return log;
    }
    return null;
  }

  function haccpResult(value) {
    if (value === true) return 'Done';
    if (value === false) return 'Not done';
    if (typeof value === 'string' && value) return value;
    return '—';
  }

  function haccpProcessResult(value) {
    return value === true ? 'Running' : 'Not running';
  }

  function haccpDisplay(item, value) {
    return item[2] === 'optional' ? haccpProcessResult(value) : haccpResult(value);
  }

  function haccpItemGroups(type) {
    var items = HACCP_ITEMS[type];
    if (Array.isArray(items)) return [[null, items]];
    var groups = [];
    // Pre-Op: process selection goes first, directly under the objective text.
    if (type === 'pre_op' && items.specific['Processes occurring today']) {
      groups.push(['Processes occurring today', items.specific['Processes occurring today']]);
    }
    groups.push(['General', items.general]);
    Object.keys(items.specific).forEach(function (title) {
      if (type === 'pre_op' && title === 'Processes occurring today') return;
      groups.push([title, items.specific[title]]);
    });
    return groups;
  }

  function haccpSectionEnabled(title, date) {
    var keys = HACCP_PROCESS_SECTIONS[title];
    if (!keys) return true;
    var preOp = haccpActive(date, 'pre_op');
    var answers = preOp && preOp.answers;
    if (!answers) return false;
    for (var i = 0; i < keys.length; i++) {
      if (answers[keys[i]] === true) return true;
    }
    return false;
  }

  function haccpField(label, key, value, multiline) {
    var input = multiline
      ? el('textarea', { rows: '2', 'data-haccp-field': key })
      : el('input', { type: 'text', 'data-haccp-field': key });
    if (value != null) input.value = String(value);
    return el('div', { class: 'field' }, el('label', { text: label }), input);
  }

  function buildPreshipmentBlock(previous) {
    var result = el('select', { 'data-haccp-preshipment': '' },
      el('option', { value: '', text: 'Choose…' }),
      el('option', { value: 'pass', text: 'Pass' }),
      el('option', { value: 'fail', text: 'Fail' }));
    var initials = el('input', { type: 'text', 'data-haccp-preship-initials': '' });
    if (previous) {
      if (previous.preshipment_result) result.value = previous.preshipment_result;
      if (previous.preshipment_initials) initials.value = previous.preshipment_initials;
    }
    return el('div', { class: 'haccp-preshipment' },
      el('h4', { text: 'Pre-Shipment Review' }),
      el('div', { class: 'field-grid' },
        el('div', { class: 'field' }, el('label', { text: 'Pass/Fail' }), result),
        el('div', { class: 'field' }, el('label', { text: 'Initials:' }), initials)));
  }

  function ccpRow(values) {
    values = values || {};
    function check(key) {
      return el('input', { type: 'checkbox', 'data-ccp-field': key,
        checked: values[key] === true });
    }
    var time = el('input', { type: 'time', 'data-ccp-field': 'time' });
    if (values.time) time.value = String(values.time);
    var rack = el('input', { type: 'text', 'data-ccp-field': 'rack' });
    if (values.rack) rack.value = String(values.rack);
    return el('tr', { 'data-ccp-row': '' },
      el('td', {}, time), el('td', {}, check('visual')),
      el('td', {}, check('spray')), el('td', {}, rack), el('td', {}, check('feet_bin')));
  }

  function buildCcpRows(previous) {
    var body = el('tbody');
    var rows = previous && previous.answers && Array.isArray(previous.answers.ccp_rows)
      ? previous.answers.ccp_rows : [];
    for (var i = 0; i < Math.max(CCP_ROW_COUNT, rows.length); i++) {
      body.append(ccpRow(rows[i]));
    }
    var table = el('table', { class: 'data-table compact ccp-table' },
      el('thead', {}, el('tr', {},
        ['Time', 'Visual inspection', 'PAA spray', 'Rack #', 'Feet bin'].map(function (h) {
          return el('th', { text: h });
        }))),
      body);
    return el('div', { class: 'table-wrap' }, table,
      el('button', {
        type: 'button', class: 'btn btn-secondary btn-small', text: 'Add row',
        onclick: function () { body.append(ccpRow()); }
      }));
  }

  function appendHaccpCriteria(parent, type) {
    (HACCP_CRITERIA[type] || []).forEach(function (entry) {
      parent.append(el('p', { class: 'muted haccp-objective', text: entry[0] + ': ' + entry[1] }));
    });
  }

  function buildHaccpForm(type, previous) {
    var form = el('div', { class: 'haccp-form' });
    if (HACCP_OBJECTIVES[type]) {
      form.append(el('p', { class: 'muted haccp-objective', text: 'Objective: ' + HACCP_OBJECTIVES[type] }));
    }
    appendHaccpCriteria(form, type);
    haccpItemGroups(type).forEach(function (group) {
      var enabled = type !== 'operational' || haccpSectionEnabled(group[0], haccpDateValue());
      var section = el('div', { class: 'haccp-section' + (enabled ? '' : ' disabled') });
      if (group[0]) {
        section.append(el('h4', {
          text: group[0] + (enabled ? '' : ' — not applicable today')
        }));
      }
      if (!enabled) {
        section.append(el('p', {
          class: 'muted',
          text: 'Tick this process on the Pre-Operational log for this date to enable the checklist.'
        }));
      }
      group[1].forEach(function (item) {
        var saved = previous && previous.answers && hasOwn(previous.answers, item[0])
          ? previous.answers[item[0]] : null;
        if (item[2] === 'text') {
          var text = el('input', { type: 'text', 'data-haccp-answer': item[0] });
          if (saved != null) text.value = String(saved);
          text.disabled = !enabled;
          section.append(el('div', { class: 'field' }, el('label', { text: item[1] }), text));
          return;
        }
        var input = el('input', { type: 'checkbox', 'data-haccp-item': item[0] });
        if (item[2] === 'optional') input.setAttribute('data-haccp-optional', 'true');
        if (saved != null) input.checked = saved === true;
        input.disabled = !enabled;
        section.append(el('div', { class: 'haccp-item' },
          el('label', { class: 'haccp-check' }, input, document.createTextNode(' ' + item[1]))));
      });
      form.append(section);
    });
    var fields = [haccpField('Initials', 'initials', previous ? previous.initials : '')];
    if (type === 'operational' || type === 'corrective_action') {
      fields.push(haccpField('Product disposition', 'product_disposition',
        previous ? previous.product_disposition : ''));
    }
    fields.push(haccpField('Notes', 'notes', previous ? previous.notes : '', true));
    if (type === 'ccp1b') form.append(buildCcpRows(previous));
    form.append(el('div', { class: 'field-grid' }, fields));
    form.append(buildPreshipmentBlock(previous));
    form.append(el('div', { class: 'form-actions' },
      el('button', {
        type: 'button', class: 'btn btn-primary',
        text: previous ? 'Submit correction' : 'Submit ' + HACCP_TITLES[type],
        onclick: function () { submitHaccp(type, form, previous); }
      })));
    return form;
  }

  function submitHaccp(type, form, previous) {
    var date = haccpDateValue();
    var answers = {};
    var incomplete = false;
    Array.prototype.forEach.call(form.querySelectorAll('[data-haccp-item]'), function (input) {
      if (input.disabled) return;  // process not running today
      answers[input.getAttribute('data-haccp-item')] = input.checked;
      // Process selectors are optional: only the days a process runs are ticked.
      if (!input.checked && input.getAttribute('data-haccp-optional') !== 'true') incomplete = true;
    });
    Array.prototype.forEach.call(form.querySelectorAll('[data-haccp-answer]'), function (input) {
      answers[input.getAttribute('data-haccp-answer')] = input.value.trim();
    });
    if (type === 'ccp1b') {
      answers.ccp_rows = Array.prototype.map.call(form.querySelectorAll('[data-ccp-row]'), function (row) {
        function value(key) { return row.querySelector('[data-ccp-field="' + key + '"]'); }
        return {
          time: value('time').value, visual: value('visual').checked,
          spray: value('spray').checked, rack: value('rack').value.trim(),
          feet_bin: value('feet_bin').checked
        };
      });
    }
    if (incomplete && HACCP_TYPES.indexOf(type) !== -1) {
      toast('Check every completed item before submitting.', 'error'); return;
    }
    if (previous && !str(els.haccpDate.value)) { toast('Select a date before submitting.', 'error'); return; }
    var fields = {};
    Array.prototype.forEach.call(form.querySelectorAll('[data-haccp-field]'), function (input) {
      fields[input.getAttribute('data-haccp-field')] = input.value.trim();
    });
    if (!fields.initials) { toast('Enter your initials to sign the log.', 'error'); return; }
    var preResult = form.querySelector('[data-haccp-preshipment]');
    var preInitials = form.querySelector('[data-haccp-preship-initials]');
    if (!preResult || !preResult.value || !preInitials || !preInitials.value.trim()) {
      toast('Complete the Pre-Shipment Review result and initials.', 'error'); return;
    }
    var body = {
      p_log_date: date, p_log_type: type, p_answers: answers,
      p_initials: fields.initials,
      p_product_disposition: fields.product_disposition || '', p_notes: fields.notes || '',
      p_preshipment_result: preResult.value,
      p_preshipment_initials: preInitials.value.trim()
    };
    apiFetch(SUPABASE_URL + '/rest/v1/rpc/submit_haccp_log', {
      method: 'POST', body: JSON.stringify(body)
    }).then(function (res) { return readJson(res); }).then(function () {
      toast(previous ? 'Correction submitted — previous log superseded.' : 'HACCP log submitted.', 'success');
      return refreshAll();
    }).catch(function (err) {
      toast(err.message || 'Could not submit HACCP log.', 'error');
    });
  }

  function ccpRowsTable(rows) {
    rows = Array.isArray(rows) ? rows : [];
    return makeTable(['Time', 'Visual inspection', 'PAA spray', 'Rack #', 'Feet bin'],
      rows.map(function (row) {
        return [el('span', { text: str(row.time || '—') }),
                el('span', { text: haccpResult(row.visual) }),
                el('span', { text: haccpResult(row.spray) }),
                el('span', { text: str(row.rack || '—') }),
                el('span', { text: haccpResult(row.feet_bin) })];
      }));
  }

  function haccpHtml(logs) {
    var html = ['<!doctype html><html lang="en"><head><meta charset="utf-8">',
      '<title>Chickentown HACCP logs</title><style>',
      'body{font-family:system-ui,sans-serif;margin:24px;color:#123}',
      'h1{font-size:20px}h2{font-size:16px;margin-top:24px}',
      'table{border-collapse:collapse;width:100%;font-size:13px}',
      'th,td{border:1px solid #bbb;padding:6px;text-align:left;vertical-align:top}',
      'th{background:#eef3ef}</style></head><body>',
      '<h1>Chickentown Processing — HACCP sanitation logs</h1>',
      '<p>Generated ' + escapeHtml(formatTempTime(new Date(), true)) + '</p>'];
    logs.slice().sort(function (a, b) {
      return str(a.log_date).localeCompare(str(b.log_date)) || str(a.log_type).localeCompare(str(b.log_type));
    }).forEach(function (log) {
      html.push('<h2>' + escapeHtml(log.log_date) + ' — ' +
        escapeHtml(HACCP_TITLES[log.log_type] || log.log_type) + '</h2>');
      if (HACCP_OBJECTIVES[log.log_type]) {
        html.push('<p><strong>Objective:</strong> ' + escapeHtml(HACCP_OBJECTIVES[log.log_type]) + '</p>');
      }
      (HACCP_CRITERIA[log.log_type] || []).forEach(function (entry) {
        html.push('<p><strong>' + escapeHtml(entry[0]) + ':</strong> ' + escapeHtml(entry[1]) + '</p>');
      });
      html.push('<p>Completed by ' + escapeHtml(log.completed_by) + ' · Initials ' +
        escapeHtml(log.initials) + ' · ' + escapeHtml(log.completed_at) +
        (log.status === 'superseded' ? ' · SUPERSEDED' : '') + '</p>');
      var answers = log.answers || {};
      haccpItemGroups(log.log_type).forEach(function (group) {
        var enabled = log.log_type !== 'operational' ||
          haccpSectionEnabled(group[0], log.log_date);
        var heading = group[0] + (enabled ? '' : ' — not applicable');
        if (group[0]) html.push('<h3' + (enabled ? '' : ' class="muted"') + '>' +
          escapeHtml(heading) + '</h3>');
        html.push('<table><thead><tr><th>Check</th><th>Result</th></tr></thead><tbody>');
        group[1].forEach(function (item) {
          html.push('<tr><td>' + escapeHtml(item[1]) + '</td><td>' +
            escapeHtml(enabled ? haccpDisplay(item, answers[item[0]]) : 'Not applicable') +
            '</td></tr>');
        });
        html.push('</tbody></table>');
      });
      if (log.log_type === 'ccp1b') {
        html.push('<table><thead><tr><th>Time</th><th>Visual inspection</th><th>PAA spray</th><th>Rack #</th><th>Feet bin</th></tr></thead><tbody>');
        (Array.isArray(answers.ccp_rows) ? answers.ccp_rows : []).forEach(function (row) {
          html.push('<tr><td>' + escapeHtml(str(row.time || '—')) + '</td><td>' +
            escapeHtml(haccpResult(row.visual)) + '</td><td>' +
            escapeHtml(haccpResult(row.spray)) + '</td><td>' +
            escapeHtml(str(row.rack || '—')) + '</td><td>' +
            escapeHtml(haccpResult(row.feet_bin)) + '</td></tr>');
        });
        html.push('</tbody></table>');
      }
      if (log.log_type === 'operational') {
        html.push('<p><strong>Product disposition:</strong> ' + escapeHtml(log.product_disposition || '—') + '</p>');
      }
      html.push('<p><strong>Notes:</strong> ' + escapeHtml(log.notes || '—') + '</p>');
      html.push('<h3>Pre-Shipment Review</h3>');
      html.push('<table><thead><tr><th>Result</th><th>Initials</th></tr></thead><tbody><tr><td>' +
        escapeHtml(str(log.preshipment_result || '—')) + '</td><td>' +
        escapeHtml(str(log.preshipment_initials || '—')) + '</td></tr></tbody></table>');
    });
    html.push('</body></html>');
    return html.join('\n');
  }

  function downloadHaccp(logs, filename) {
    if (typeof Blob === 'undefined' || !URL.createObjectURL) {
      toast('This browser cannot download files.', 'error');
      return;
    }
    var url = URL.createObjectURL(new Blob([haccpHtml(logs)], { type: 'text/html;charset=utf-8' }));
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function renderHaccpHistory() {
    var rows = state.haccpLogs.slice().sort(function (a, b) {
      return str(b.log_date).localeCompare(str(a.log_date));
    }).map(function (log) {
      return [
        el('span', { text: str(log.log_date) }),
        el('span', { text: HACCP_TITLES[log.log_type] || str(log.log_type) }),
        el('span', { text: str(log.completed_by) }),
        el('span', { text: str(log.initials) }),
        el('span', { text: log.status === 'superseded' ? 'Superseded' : 'Submitted' }),
        el('button', {
          type: 'button', class: 'btn btn-secondary btn-small', text: 'Download',
          onclick: function () {
            downloadHaccp([log], 'HACCP-' + log.log_date + '-' + log.log_type + '.html');
          }
        })
      ];
    });
    els.haccpHistory.replaceChildren.apply(els.haccpHistory, rows.map(function (cells) {
      return el('tr', {}, cells.map(function (cell) { return el('td', {}, cell); }));
    }));
  }

  function renderHaccp() {
    if (!els.haccpForms) return;
    var date = haccpDateValue();
    var cards = HACCP_TYPES.concat(INFREQUENT_TYPES).map(function (type) {
      var active = haccpActive(date, type);
      var card = el('div', { class: 'card haccp-card' }, el('h3', { text: HACCP_TITLES[type] }));
      if (active) {
        var answers = active.answers || {};
        if (HACCP_OBJECTIVES[type]) {
          card.append(el('p', { class: 'muted haccp-objective', text: 'Objective: ' + HACCP_OBJECTIVES[type] }));
        }
        appendHaccpCriteria(card, type);
        card.append(el('p', {
          class: 'muted',
          text: 'Submitted ' + str(active.completed_at) + ' by ' + str(active.completed_by) +
            ' · Initials ' + str(active.initials)
        }));
        haccpItemGroups(type).forEach(function (group) {
          var enabled = type !== 'operational' || haccpSectionEnabled(group[0], date);
          if (group[0]) card.append(el('h4', {
            text: group[0] + (enabled ? '' : ' — not applicable')
          }));
          card.append(makeTable(['Check', 'Result'], group[1].map(function (item) {
            return [el('span', { text: item[1] }),
              el('span', { text: enabled
                ? haccpDisplay(item, answers[item[0]]) : 'Not applicable' })];
          }), enabled ? '' : 'not-applicable'));
        });
        if (type === 'ccp1b') card.append(ccpRowsTable(answers.ccp_rows));
        card.append(el('p', { class: 'legend',
          text: (type === 'operational' ? 'Product disposition: ' + str(active.product_disposition || '—') + ' · ' : '') +
            'Notes: ' + str(active.notes || '—') }));
        card.append(makeTable(['Pre-Shipment Review', 'Result', 'Initials'], [[
          el('span', { text: 'Pass/Fail' }),
          el('span', { text: str(active.preshipment_result || '—') }),
          el('span', { text: str(active.preshipment_initials || '—') })
        ]]));
        card.append(el('div', { class: 'form-actions' },
          el('button', {
            type: 'button', class: 'btn btn-secondary', text: 'Download log',
            onclick: function () { downloadHaccp([active], 'HACCP-' + date + '-' + type + '.html'); }
          }),
          el('button', {
            type: 'button', class: 'btn btn-secondary', text: 'Submit correction',
            onclick: function () {
              card.replaceChildren(buildHaccpForm(type, active));
            }
          })));
      } else {
        card.append(buildHaccpForm(type, null));
      }
      return card;
    });
    els.haccpForms.replaceChildren.apply(els.haccpForms, cards.slice(0, HACCP_TYPES.length));
    els.haccpInfrequentForms.replaceChildren.apply(
      els.haccpInfrequentForms, cards.slice(HACCP_TYPES.length));
    renderHaccpHistory();
  }

  // ------------------------------------------------- per-cutsheet progress rail
  function progressStats(id, submission) {
    var row = state.progressBySubmission.get(String(id)) || null;
    var answers = (row && row.answers) || {};
    var done = 0, wip = 0, active = 0, voided = 0;
    PROGRESS_ITEMS.forEach(function (pair) {
      if (isVoidedSection(pair[0], submission)) { voided++; return; }
      active++;
      var value = str(answers[pair[0]]);
      if (value === 'DONE') done++;
      else if (value === 'WIP') wip++;
    });
    // A WIP section counts as half complete so the bar moves during the week.
    // Voided sections are excluded from the denominator entirely.
    var pct = active ? Math.round((done + wip * 0.5) / active * 100) : 100;
    return {
      row: row, done: done, wip: wip, active: active, voided: voided, pct: pct,
      submitted: !!(row && row.status === 'submitted')
    };
  }

  function progressBar(pct, submitted) {
    var fill = el('span', { class: 'progress-bar-fill' + (submitted ? ' finalized' : '') });
    fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    return el('div', {
      class: 'progress-bar', role: 'progressbar', 'aria-label': 'Checklist progress',
      'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100'
    }, fill);
  }

  function formatProgressStamp(value) {
    var text = str(value);
    if (!text) return '—';
    var parts = zonedParts(text);
    if (!parts) return text;
    return parts.month + '-' + parts.day + ' ' + parts.hour + ':' + parts.minute;
  }

  function collectProgress(root) {
    var answers = {};
    Array.prototype.forEach.call(root.querySelectorAll('[data-progress-key]'), function (select) {
      answers[select.getAttribute('data-progress-key')] = select.value;
    });
    return answers;
  }

  function progressDraftFor(id, row, submission) {
    var draft = state.progressDrafts[String(id)];
    var saved = (row && row.answers) || {};
    var answers = {};
    PROGRESS_ITEMS.forEach(function (pair) {
      var key = pair[0];
      answers[key] = isVoidedSection(key, submission) ? ''
        : (draft && hasOwn(draft.answers, key) ? str(draft.answers[key]) : str(saved[key]));
    });
    return {
      answers: answers,
      initials: draft ? draft.initials : str(row && row.initials),
      dirty: !!draft
    };
  }

  function buildProgressRail(s) {
    var stats = progressStats(s.id, s);
    var locked = stats.submitted || state.progressUnavailable;
    var draft = progressDraftFor(s.id, stats.row, s);
    var rail = card('Production checklist', 'One dropdown per cut-sheet section');
    rail.classList.add('progress-rail');
    var summary = el('p', { class: 'progress-summary' });

    function refreshSummary() {
      var done = 0, wip = 0;
      Array.prototype.forEach.call(rail.querySelectorAll('[data-progress-key]'), function (select) {
        if (select.getAttribute('data-progress-void') === 'true') return;
        if (select.value === 'DONE') done++;
        else if (select.value === 'WIP') wip++;
      });
      var pct = stats.active ? Math.round((done + wip * 0.5) / stats.active * 100) : 100;
      summary.textContent = done + ' of ' + stats.active + ' done · ' + wip +
        ' in progress' + (stats.voided ? ' · ' + stats.voided + ' voided (0 birds)' : '') +
        ' · ' + pct + '%' + (draft.dirty ? ' · unsaved changes' : '');
      var bar = rail.querySelector('.progress-bar');
      var fill = rail.querySelector('.progress-bar-fill');
      if (bar && fill) {
        bar.setAttribute('aria-valuenow', String(pct));
        fill.style.width = pct + '%';
      }
    }

    function markDirty() {
      state.progressDrafts[String(s.id)] = {
        answers: collectProgress(rail), initials: initials.value
      };
      draft.dirty = true;
      refreshSummary();
    }

    var body = el('div', { class: 'progress-body' });
    PROGRESS_ITEMS.forEach(function (pair) {
      var voided = isVoidedSection(pair[0], s);
      var select = el('select', {
        'data-progress-key': pair[0],
        'data-progress-void': voided ? 'true' : 'false',
        'aria-label': pair[1] + ' status' + (voided ? ' — voided, 0 birds' : ''),
        disabled: locked || voided,
        onchange: markDirty
      }, [
        el('option', { value: '', text: 'Not started' }),
        el('option', { value: 'WIP', text: 'WIP' }),
        el('option', { value: 'DONE', text: 'DONE' })
      ]);
      select.value = voided ? '' : draft.answers[pair[0]];
      body.append(el('div', { class: 'progress-row' + (voided ? ' voided' : '') },
        el('label', { text: pair[1] }),
        voided ? el('span', { class: 'void-badge', text: 'VOID · 0 birds' }) : null,
        select));
    });

    var initials = el('input', {
      type: 'text', maxlength: '20', placeholder: 'Your initials',
      'data-progress-initials': '', disabled: locked, oninput: markDirty
    });
    initials.value = draft.initials;

    var meta = el('p', { class: 'muted progress-meta' });
    function refreshMeta() {
      var row = state.progressBySubmission.get(String(s.id));
      meta.textContent = row
        ? 'Last updated by ' + str(row.initials) + ' · ' + formatProgressStamp(row.updated_at) +
          ' · ' + str(row.updated_by || 'staff') +
          (row.status === 'submitted' ? ' · Finalized ' + formatProgressStamp(row.submitted_at) : '')
        : 'No progress saved yet for this cut sheet.';
    }

    function finish(rpc, body, message) {
      apiFetch(SUPABASE_URL + '/rest/v1/rpc/' + rpc, {
        method: 'POST', body: JSON.stringify(body)
      }).then(function (res) { return readJson(res); }).then(function () {
        delete state.progressDrafts[String(s.id)];
        toast(message, 'success');
        return refreshAll();
      }).catch(function (err) {
        toast(err.message || 'Could not update checklist.', 'error');
      });
    }

    var saveBtn = el('button', {
      type: 'button', class: 'btn btn-primary btn-small', text: 'Save progress',
      disabled: locked,
      onclick: function () {
        var who = initials.value.trim();
        if (!who) { toast('Enter your initials to save progress.', 'error'); return; }
        finish('save_cutsheet_progress', {
          p_submission_id: s.id,
          p_answers: collectProgress(rail),
          p_initials: who
        }, 'Checklist saved.');
      }
    });

    var finalizeBtn = el('button', {
      type: 'button', class: 'btn btn-secondary btn-small',
      text: stats.submitted ? 'Reopen week' : 'Finalize week',
      disabled: state.progressUnavailable,
      onclick: function () {
        var who = initials.value.trim();
        if (!who) { toast('Enter your initials to sign the log.', 'error'); return; }
        var reopen = stats.submitted;
        if (!window.confirm(reopen
          ? 'Reopen this checklist for further edits?'
          : 'Finalize this checklist for the week? It will be locked until reopened.')) return;
        finish(reopen ? 'reopen_cutsheet_progress' : 'finalize_cutsheet_progress',
          reopen ? { p_submission_id: s.id }
                 : { p_submission_id: s.id, p_initials: who },
          reopen ? 'Checklist reopened.' : 'Week finalized.');
      }
    });

    rail.append(summary, progressBar(stats.pct, stats.submitted), body,
      el('label', { class: 'progress-field' }, el('span', { text: 'Initials' }), initials),
      meta);
    if (state.progressUnavailable) {
      rail.append(el('p', { class: 'notice notice-warn' },
        'Checklist storage is not available yet. Apply the Supabase migration to enable saving.'));
    }
    rail.append(el('div', { class: 'progress-actions' }, saveBtn, finalizeBtn));

    refreshSummary();
    refreshMeta();
    return rail;
  }

  // ----------------------------------------------------- manager cut-sheet edit
  function editableKeys(s) {
    var keys = KEY_ORDER.filter(function (key) {
      if (COMMON_KEYS.indexOf(key) !== -1) return true;
      return s.species === 'turkey' ? key.indexOf('t_') === 0 : key.indexOf('b_') === 0;
    });
    Object.keys(s.answers).forEach(function (key) {
      if (keys.indexOf(key) === -1) keys.push(key);
    });
    return keys;
  }

  function editInput(key, value) {
    var selectValues;
    if (key === 'species') {
      return el('input', { type: 'text', value: str(value), disabled: true });
    }
    if (typeof value === 'boolean') {
      var checkbox = el('input', { type: 'checkbox' });
      checkbox.checked = !!value;
      return checkbox;
    }
    if (PACKAGING_KEYS.has(key)) selectValues = ['bulk', 'retail', 'pet_treat'];
    else if (key === 't_bone') selectValues = ['bone_in', 'boneless'];
    else if (key === 't_skin') selectValues = ['skin_on', 'skinless'];
    else if (key === 'b_wing_style') selectValues = ['split', 'whole'];
    if (selectValues) {
      var select = el('select', {}, selectValues.map(function (option) {
        return el('option', { value: option, text: option });
      }));
      if (selectValues.indexOf(str(value)) === -1) {
        select.append(el('option', { value: str(value), text: str(value) || '—' }));
      }
      select.value = str(value);
      return select;
    }
    if (NUMERIC_KEYS.has(key) || typeof value === 'number') {
      return el('input', {
        type: 'number', step: 'any', min: '0',
        value: value == null || value === '' ? '0' : String(value)
      });
    }
    return el('input', { type: 'text', value: str(value) });
  }

  function collectEditAnswers(root, keys) {
    var answers = {};
    keys.forEach(function (key) {
      var input = root.querySelector('[data-edit-key="' + key + '"]');
      if (!input) return;
      if (input.type === 'checkbox') answers[key] = input.checked;
      else if (input.tagName === 'SELECT') answers[key] = input.value;
      else if (input.type === 'number') answers[key] = input.value === '' ? 0 : Number(input.value);
      else answers[key] = input.value;
    });
    return answers;
  }

  function editorDefault(key) {
    // Missing keys must still produce a value the submission validator accepts.
    if (key === 'b_wing_style') return 'split';
    if (key === 't_bone') return 'bone_in';
    if (key === 't_skin') return 'skin_on';
    if (BONE_PART_KEYS.has(key)) return 'BULK';
    if (PACKAGING_KEYS.has(key)) return 'bulk';
    if (NUMERIC_KEYS.has(key)) return 0;
    if (key === 'custom_labels') return false;
    return '';
  }

  function buildCutSheetEditCard(s) {
    var keys = editableKeys(s);
    var editCard = card('Edit cut sheet',
      'Manager edits keep the current status and are logged with before/after values');
    var rows = keys.map(function (key) {
      var value = hasOwn(s.answers, key) ? s.answers[key] : editorDefault(key);
      if (value === '' || value == null) value = editorDefault(key);
      var input = editInput(key, value);
      input.setAttribute('data-edit-key', key);
      return [el('span', { text: labelFor(key) }), input];
    });
    var details = el('details', { class: 'edit-fields' },
      el('summary', { text: 'Edit client answers (' + keys.length + ' fields)' }),
      makeTable(['Field', 'Value'], rows));
    var reason = el('input', {
      type: 'text', maxlength: '500', placeholder: 'Reason for this edit'
    });
    var initials = el('input', {
      type: 'text', maxlength: '20', placeholder: 'Your initials'
    });
    var save = el('button', {
      type: 'button', class: 'btn btn-primary btn-small', text: 'Save edit',
      onclick: function () {
        var who = initials.value.trim();
        var why = reason.value.trim();
        if (!who) { toast('Enter your initials to sign the edit.', 'error'); return; }
        if (!why) { toast('Enter a reason for the edit.', 'error'); return; }
        apiFetch(SUPABASE_URL + '/rest/v1/rpc/edit_cutsheet_submission', {
          method: 'POST',
          body: JSON.stringify({
            p_submission_id: s.id,
            p_answers: collectEditAnswers(editCard, keys),
            p_reason: why,
            p_initials: who
          })
        }).then(function (res) { return readJson(res); }).then(function () {
          toast('Cut sheet updated and logged.', 'success');
          return refreshAll();
        }).catch(function (err) {
          toast(err.message || 'Could not save the edit.', 'error');
        });
      }
    });
    editCard.append(details,
      el('div', { class: 'edit-meta-fields' },
        el('label', {}, el('span', { text: 'Reason' }), reason),
        el('label', {}, el('span', { text: 'Initials' }), initials)),
      el('div', { class: 'form-actions' }, save));
    return editCard;
  }

  // -------------------------------------------------------- temperature page
  // Readings are appended by the ingest Edge Function, not by this browser.
  // The PWA only reads REST views and calls manager-only RPCs, exactly like
  // the HACCP page. No third-party chart library: the SVG is built by hand so
  // the service worker can cache the whole shell and the page works offline.
  var TEMP_COLORS = ['#1b5c41', '#b45309', '#2563eb', '#a51d2d', '#7c3aed', '#0f766e'];

  function pad2(value) { return ('0' + value).slice(-2); }

  function tempEnsureRange() {
    if (!els.tempFrom || state.tempRangeTouched) return;
    // Keep the default range rolling: a dashboard left open overnight must
    // still include uplinks that arrived after it was first loaded.
    var to = new Date();
    var from = new Date(to.getTime() - 24 * 60 * 60 * 1000);
    els.tempFrom.value = zonedInputValue(from);
    els.tempTo.value = zonedInputValue(to);
  }

  function fetchTempDevices() {
    return apiFetch(SUPABASE_URL + '/rest/v1/temp_devices?select=*&active=eq.true&order=label.asc')
      .then(function (res) {
        // The tables may not be migrated yet. Treat that as "no probes yet"
        // rather than an error toast on every sign-in.
        if (res.status === 404) return [];
        return readJson(res);
      })
      .then(function (rows) {
        if (!Array.isArray(rows)) throw new Error('Unexpected probe response.');
        state.tempDevices = rows;
      });
  }

  function fetchTempReadings() {
    tempEnsureRange();
    var params = ['select=*', 'order=time.asc', 'limit=5000'];
    if (els.tempFrom && els.tempFrom.value) {
      params.push('time=gte.' + encodeURIComponent(zonedInputToIso(els.tempFrom.value)));
    }
    if (els.tempTo && els.tempTo.value) {
      params.push('time=lt.' + encodeURIComponent(zonedInputToIso(els.tempTo.value)));
    }
    var device = els.tempDevice ? els.tempDevice.value : '';
    if (device) params.push('device_eui=eq.' + encodeURIComponent(device));
    return apiFetch(SUPABASE_URL + '/rest/v1/temp_readings?' + params.join('&'))
      .then(function (res) {
        if (res.status === 404) return [];  // tables not migrated yet
        return readJson(res);
      })
      .then(function (rows) {
        if (!Array.isArray(rows)) throw new Error('Unexpected temperature response.');
        state.tempReadings = rows;
      });
  }

  function tempDeviceFor(eui) {
    for (var i = 0; i < state.tempDevices.length; i++) {
      if (state.tempDevices[i].dev_eui === eui) return state.tempDevices[i];
    }
    return null;
  }

  function tempLimits(device, channel) {
    if (!device) return { min: null, max: null };
    var prefix = Number(channel) === 2 ? 'threshold2_' : 'threshold1_';
    return {
      min: device[prefix + 'min'] != null ? Number(device[prefix + 'min']) : null,
      max: device[prefix + 'max'] != null ? Number(device[prefix + 'max']) : null
    };
  }

  function tempChannelLabel(reading) {
    if (reading.channel_label) return str(reading.channel_label);
    var device = tempDeviceFor(reading.device_eui);
    if (!device) return str(reading.device_eui);
    return Number(reading.channel) === 2
      ? str(device.channel2_label || device.label)
      : str(device.channel1_label || device.label);
  }

  function renderTempDeviceOptions() {
    if (!els.tempDevice) return;
    var previous = els.tempDevice.value;
    var options = [el('option', { value: '', text: 'All probes' })].concat(state.tempDevices.map(function (d) {
      return el('option', {
        value: d.dev_eui,
        text: (d.label || d.dev_eui) + (d.location ? ' — ' + d.location : '')
      });
    }));
    els.tempDevice.replaceChildren.apply(els.tempDevice, options);
    if (previous && !state.tempDevices.some(function (d) { return d.dev_eui === previous; })) previous = '';
    els.tempDevice.value = previous;
  }

  function tempVisibleReadings() {
    var device = els.tempDevice ? els.tempDevice.value : '';
    var channel = els.tempChannel ? els.tempChannel.value : '';
    return state.tempReadings.filter(function (r) {
      if (device && r.device_eui !== device) return false;
      if (channel && String(r.channel) !== channel) return false;
      return r.temperature_c != null && isFinite(Number(r.temperature_c));
    }).sort(function (a, b) { return Date.parse(a.time) - Date.parse(b.time); });
  }

  // The whole dashboard runs on plant time (Eastern), even if a staff browser
  // is set to UTC or another zone. Intl handles EST/EDT and DST transitions.
  var DASH_TIME_ZONE = 'America/New_York';
  var TEMP_TIME_ZONE = DASH_TIME_ZONE;

  function zonedParts(value) {
    var d = value instanceof Date ? value : new Date(value);
    if (isNaN(d.getTime())) return null;
    var parts = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: DASH_TIME_ZONE,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
      timeZoneName: 'short'
    }).formatToParts(d).forEach(function (p) {
      if (p.type !== 'literal') parts[p.type] = p.value;
    });
    parts.hour = pad2(String(Number(parts.hour) % 24));
    return parts;
  }

  function formatTempTime(value, withDate) {
    var parts = zonedParts(value);
    if (!parts) return str(value);
    var clock = parts.hour + ':' + parts.minute;
    return withDate
      ? parts.year + '-' + parts.month + '-' + parts.day + ' ' + clock + ' ' + (parts.timeZoneName || 'ET')
      : clock;
  }

  function zonedDate(parts) {
    return parts.year + '-' + parts.month + '-' + parts.day;
  }

  // Value for a datetime-local input, in Eastern wall-clock time.
  function zonedInputValue(value) {
    var parts = zonedParts(value);
    if (!parts) return '';
    return zonedDate(parts) + 'T' + parts.hour + ':' + parts.minute;
  }

  // Parse a datetime-local value as Eastern wall time into a UTC instant.
  // Guessing in UTC then correcting by the zone offset handles EST and EDT.
  function zonedInputToIso(text) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(str(text));
    if (!m) return new Date(text).toISOString();
    var guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
    var p = zonedParts(new Date(guess));
    if (!p) return new Date(guess).toISOString();
    var shifted = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
    return new Date(guess - (shifted - guess)).toISOString();
  }

  // Readings stay in Celsius in the database; staff see Fahrenheit.
  function cToF(value) {
    return value == null ? null : Number(value) * 9 / 5 + 32;
  }
  function fToC(value) {
    return value == null ? null : (Number(value) - 32) * 5 / 9;
  }
  function formatTempF(value, places) {
    if (value == null || !isFinite(Number(value))) return '—';
    return cToF(value).toFixed(places == null ? 2 : places) + ' °F';
  }

  function svgEl(tag, attrs, children) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (value == null || value === false) return;
      if (key === 'text') node.textContent = String(value);
      else node.setAttribute(key, String(value));
    });
    if (children) {
      (Array.isArray(children) ? children : [children]).forEach(function (child) {
        if (child != null) node.append(child);
      });
    }
    return node;
  }

  function renderTempChart(rows) {
    if (!els.tempChart) return;
    if (!rows.length) {
      els.tempChart.replaceChildren();
      return;
    }

    var width = 900, height = 280;
    var left = 58, right = 18, top = 16, bottom = 38;
    var plotW = width - left - right;
    var plotH = height - top - bottom;

    var selected = els.tempDevice ? els.tempDevice.value : '';
    var lows = [], highs = [];
    rows.forEach(function (r) {
      if (selected && r.device_eui !== selected) return;
      var limits = tempLimits(tempDeviceFor(r.device_eui), r.channel);
      if (limits.min != null) lows.push(cToF(limits.min));
      if (limits.max != null) highs.push(cToF(limits.max));
    });
    var bounds = rows.map(function (r) { return cToF(Number(r.temperature_c)); });
    var low = lows.length ? Math.min.apply(null, lows) : Infinity;
    var high = highs.length ? Math.max.apply(null, highs) : -Infinity;
    var min = Math.min.apply(null, bounds.concat(isFinite(low) ? [low] : []));
    var max = Math.max.apply(null, bounds.concat(isFinite(high) ? [high] : []));
    var pad = Math.max((max - min) * 0.12, 0.5);
    min -= pad; max += pad;
    if (max === min) { max += 1; min -= 1; }

    var t0 = Date.parse(rows[0].time);
    var t1 = Date.parse(rows[rows.length - 1].time);
    if (!(t1 > t0)) t1 = t0 + 60000;
    function xOf(iso) { return left + (Date.parse(iso) - t0) / (t1 - t0) * plotW; }
    function yOf(value) { return top + (max - Number(value)) / (max - min) * plotH; }

    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height,
      class: 'temp-svg',
      preserveAspectRatio: 'xMidYMid meet',
      role: 'img',
      'aria-label': 'Temperature over time'
    });

    // One critical-limit band per device/channel, so two probes on the same
    // LTC2 can have different limits.
    var drawnBands = {};
    rows.forEach(function (r) {
      var key = r.device_eui + ':' + r.channel;
      if (drawnBands[key]) return;
      drawnBands[key] = true;
      var limits = tempLimits(tempDeviceFor(r.device_eui), r.channel);
      if (limits.min != null && limits.max != null && limits.max > limits.min) {
        svg.append(svgEl('rect', {
          x: left, y: yOf(cToF(limits.max)), width: plotW,
          height: Math.max(yOf(cToF(limits.min)) - yOf(cToF(limits.max)), 1),
          fill: '#e2f1e9', 'fill-opacity': '0.35'
        }));
      }
    });

    // Horizontal grid + labels.
    for (var i = 0; i <= 4; i++) {
      var value = min + (max - min) * (4 - i) / 4;
      var y = top + plotH * i / 4;
      svg.append(svgEl('line', {
        x1: left, y1: y, x2: left + plotW, y2: y,
        stroke: '#d7e0d9', 'stroke-width': '1'
      }));
      svg.append(svgEl('text', {
        x: left - 8, y: y + 4, 'text-anchor': 'end', class: 'temp-axis-label',
        text: value.toFixed(1)
      }));
    }
    svg.append(svgEl('text', {
      x: left - 8, y: top - 3, 'text-anchor': 'end', class: 'temp-axis-label', text: '°F'
    }));

    // Time axis: start, middle and end.
    [0, 0.5, 1].forEach(function (fraction) {
      var at = t0 + (t1 - t0) * fraction;
      var label = formatTempTime(new Date(at).toISOString(), t1 - t0 > 36 * 3600 * 1000);
      svg.append(svgEl('text', {
        x: left + plotW * fraction, y: height - 12,
        'text-anchor': fraction === 0 ? 'start' : (fraction === 1 ? 'end' : 'middle'),
        class: 'temp-axis-label', text: label
      }));
    });

    // Break lines at gaps in the data so outages are visible, never smoothed over.
    var times = rows.map(function (r) { return Date.parse(r.time); }).sort(function (a, b) { return a - b; });
    var deltas = [];
    for (var j = 1; j < times.length; j++) deltas.push(times[j] - times[j - 1]);
    deltas.sort(function (a, b) { return a - b; });
    var medianGap = deltas.length ? deltas[Math.floor(deltas.length / 2)] : 300000;
    var gapLimit = Math.max(medianGap * 3, 60000);

    var series = {};
    rows.forEach(function (r) {
      var key = r.device_eui + ':' + r.channel;
      if (!series[key]) series[key] = [];
      series[key].push(r);
    });
    Object.keys(series).sort().forEach(function (key, index) {
      var points = series[key];
      var color = TEMP_COLORS[index % TEMP_COLORS.length];
      var segments = [[]];
      points.forEach(function (r, k) {
        if (k && Date.parse(r.time) - Date.parse(points[k - 1].time) > gapLimit) segments.push([]);
        segments[segments.length - 1].push(r);
      });
      segments.forEach(function (segment) {
        if (segment.length === 1) {
          svg.append(svgEl('circle', {
            cx: xOf(segment[0].time), cy: yOf(cToF(segment[0].temperature_c)),
            r: 2.5, fill: color
          }));
          return;
        }
        svg.append(svgEl('polyline', {
          points: segment.map(function (r) {
            return xOf(r.time).toFixed(1) + ',' + yOf(cToF(r.temperature_c)).toFixed(1);
          }).join(' '),
          fill: 'none', stroke: color, 'stroke-width': '2',
          'stroke-linejoin': 'round', 'stroke-linecap': 'round'
        }));
      });
      var last = points[points.length - 1];
      svg.append(svgEl('circle', {
        cx: xOf(last.time), cy: yOf(cToF(last.temperature_c)), r: 3.5, fill: color
      }));
    });

    var legend = el('div', { class: 'temp-legend' });
    Object.keys(series).sort().forEach(function (key, index) {
      var first = series[key][0];
      legend.append(el('span', { class: 'temp-legend-item' },
        el('span', {
          class: 'temp-swatch',
          style: 'background:' + TEMP_COLORS[index % TEMP_COLORS.length]
        }),
        document.createTextNode(tempChannelLabel(first) + ' · channel ' + first.channel)));
    });
    els.tempChart.replaceChildren(svg, legend);
  }

  function renderTempSummary(rows) {
    if (!els.tempSummary) return;
    if (!rows.length) { els.tempSummary.replaceChildren(); return; }
    var values = rows.map(function (r) { return Number(r.temperature_c); });
    var min = Math.min.apply(null, values);
    var max = Math.max.apply(null, values);
    var avg = values.reduce(function (a, b) { return a + b; }, 0) / values.length;
    var excursions = rows.filter(function (r) {
      var limits = tempLimits(tempDeviceFor(r.device_eui), r.channel);
      var value = Number(r.temperature_c);
      return (limits.min != null && value < limits.min) ||
        (limits.max != null && value > limits.max);
    }).length;
    els.tempSummary.replaceChildren(el('p', {
      class: 'muted',
      text: rows.length + ' readings · min ' + cToF(min).toFixed(2) + ' °F · max ' + cToF(max).toFixed(2) +
        ' °F · average ' + cToF(avg).toFixed(2) + ' °F · ' + excursions + ' outside registered limits'
    }));
  }

  function renderTempHistory(rows) {
    if (!els.tempHistory) return;
    var cells = rows.slice().sort(function (a, b) {
      return Date.parse(b.time) - Date.parse(a.time);
    }).slice(0, 200).map(function (r) {
      return [
        el('span', { text: formatTempTime(r.time, true) }),
        el('span', { text: tempChannelLabel(r) }),
        el('span', { text: String(r.channel) }),
        el('span', { text: formatTempF(r.temperature_c) }),
        el('span', { text: r.battery_v == null ? '—' : Number(r.battery_v).toFixed(2) + ' V' }),
        el('span', { text: r.source === 'datalog_backfill' ? 'Recovered' : 'Live' }),
        el('span', { text: (r.quality_flags && r.quality_flags.length) ? r.quality_flags.join(', ') : '—' })
      ];
    });
    els.tempHistory.replaceChildren.apply(els.tempHistory, cells.map(function (row) {
      return el('tr', {}, row.map(function (cell) { return el('td', {}, cell); }));
    }));
  }

  function renderTemp() {
    if (!els.tempChart) return;
    tempEnsureRange();
    var rows = tempVisibleReadings();
    renderTempChart(rows);
    renderTempSummary(rows);
    renderTempHistory(rows);
    if (els.tempEmpty) els.tempEmpty.classList.toggle('hidden', rows.length > 0);
  }

  function registerTempDevice(event) {
    event.preventDefault();
    hideInline(els.tempDeviceError);
    hideInline(els.tempDeviceOk);
    var eui = str(els.tdEui.value).trim().toLowerCase();
    if (!/^[0-9a-f]{16}$/.test(eui)) {
      showInline(els.tempDeviceError, 'DevEUI must be exactly 16 hexadecimal characters.');
      return;
    }
    function optionalNumber(value) {
      var text = str(value).trim();
      return text === '' ? null : Number(text);
    }
    // Limits are entered in °F but stored in °C like the readings.
    function optionalFahrenheit(value) {
      var n = optionalNumber(value);
      return n == null || !isFinite(n) ? null : Number(fToC(n).toFixed(2));
    }
    var body = {
      p_dev_eui: eui,
      p_label: str(els.tdLabel.value).trim(),
      p_location: str(els.tdLocation.value).trim(),
      p_decoder: str(els.tdDecoder.value),
      p_probe_type: str(els.tdProbe.value).trim() || 'PT100',
      p_channel1_label: str(els.tdLabel1.value).trim() || 'Channel 1',
      p_channel2_label: str(els.tdLabel2.value).trim() || 'Channel 2',
      p_calibration_ref: str(els.tdCalRef.value).trim(),
      p_calibration_due: str(els.tdCalDue.value) || null,
      p_threshold1_min: optionalFahrenheit(els.tdMin1.value),
      p_threshold1_max: optionalFahrenheit(els.tdMax1.value),
      p_threshold2_min: optionalFahrenheit(els.tdMin2.value),
      p_threshold2_max: optionalFahrenheit(els.tdMax2.value)
    };
    els.tdSubmit.disabled = true;
    callRpc('register_temp_device', body, 'Probe saved. It is ready for the device to join.')
      .then(function () {
        els.tempDeviceForm.reset();
        showInline(els.tempDeviceOk, 'Probe ' + eui + ' is registered. Power on the device and attach the webhook; readings appear automatically.');
      })
      .catch(function (err) { showInline(els.tempDeviceError, 'Could not save probe: ' + err.message); })
      .finally(function () { els.tdSubmit.disabled = false; });
  }

  function csvCell(value) {
    var text = str(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }

  function buildTempCsv(result) {
    var meta = [
      '# export_id,' + result.export_id,
      '# generated_at_utc,' + result.generated_at,
      '# generated_by,' + str(result.actor),
      '# from_utc,' + result.from_time,
      '# to_utc,' + result.to_time,
      '# device_filter,' + str(result.device_filter || 'all'),
      '# local_timezone,' + DASH_TIME_ZONE,
      '# record_count,' + result.rows.length,
      '# note,Times are device timestamps when available; temperatures are °F; see quality_flags.'
    ];
    var header = 'timestamp_utc,timestamp_local,device_eui,probe_label,channel_label,location,channel,temperature_f,' +
      'battery_v,f_port,f_cnt,source,quality_flags,calibration_ref';
    var lines = result.rows.map(function (r) {
      return [
        r.time,
        csvCell(formatTempTime(r.time, true)),
        r.device_eui,
        csvCell(r.probe_label),
        csvCell(tempChannelLabel(r)),
        csvCell(r.location),
        r.channel,
        cToF(r.temperature_c) == null ? '' : cToF(r.temperature_c).toFixed(2),
        r.battery_v,
        r.f_port,
        r.f_cnt,
        r.source,
        csvCell((r.quality_flags || []).join(' ')),
        csvCell(r.calibration_ref)
      ].join(',');
    });
    return meta.concat([header]).concat(lines).join('\r\n') + '\r\n';
  }

  function sha256Hex(text) {
    if (!window.crypto || !window.crypto.subtle || typeof TextEncoder === 'undefined') {
      return Promise.resolve('');
    }
    return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
      .then(function (buffer) {
        return Array.prototype.map.call(new Uint8Array(buffer), function (byte) {
          return pad2(byte.toString(16));
        }).join('');
      })
      .catch(function () { return ''; });
  }

  function downloadText(filename, text, mime) {
    if (typeof Blob === 'undefined' || !URL.createObjectURL) {
      toast('This browser cannot download files.', 'error');
      return;
    }
    var url = URL.createObjectURL(new Blob([text], { type: mime || 'text/plain;charset=utf-8' }));
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function exportTempCsv() {
    if (!els.tempFrom || !els.tempTo) return;
    tempEnsureRange();
    var from = zonedInputToIso(els.tempFrom.value);
    var to = zonedInputToIso(els.tempTo.value);
    var device = els.tempDevice ? els.tempDevice.value : '';
    els.tempExport.disabled = true;
    apiFetch(SUPABASE_URL + '/rest/v1/rpc/begin_temp_export', {
      method: 'POST',
      body: JSON.stringify({ p_from: from, p_to: to, p_device_eui: device })
    }).then(function (res) { return readJson(res); }).then(function (result) {
      if (!result || !Array.isArray(result.rows)) throw new Error('Export returned no data.');
      var csv = buildTempCsv(result);
      return sha256Hex(csv).then(function (hash) {
        if (hash) {
          apiFetch(SUPABASE_URL + '/rest/v1/rpc/finalize_temp_export', {
            method: 'POST',
            body: JSON.stringify({
              p_export_id: result.export_id,
              p_sha256: hash,
              p_row_count: result.rows.length
            })
          }).catch(function () { /* the CSV is still delivered; audit may be incomplete */ });
        }
        downloadText('temperature-' + result.from_time.slice(0, 10) + '-to-' +
          result.to_time.slice(0, 10) + '.csv', csv, 'text/csv;charset=utf-8');
        toast('Exported ' + result.rows.length + ' readings.', 'success');
      });
    }).catch(function (err) {
      toast('Export failed: ' + err.message, 'error');
    }).finally(function () { els.tempExport.disabled = false; });
  }

  // ------------------------------------------------------------ views / nav
  function setView(view) {
    state.view = view;
    ['list', 'detail', 'edits', 'haccp', 'temp', 'labels', 'trace'].forEach(function (name) {
      els['view-' + name].classList.toggle('hidden', name !== view);
      var tab = els['tab-' + name];
      var active = name === view;
      tab.classList.toggle('active', active);
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    });
    els['tab-detail'].classList.toggle('hidden', view !== 'detail');
    if (view === 'list') renderList();
    if (view === 'edits') renderEdits();
    if (view === 'detail') renderDetail();
    if (view === 'haccp') renderHaccp();
    if (view === 'temp') renderTemp();
    if (view === 'labels') renderLabels();
    if (view === 'trace') renderTrace();
    window.scrollTo(0, 0);
  }

  // ----------------------------------------------------------- farm selector
  function distinctFarms() {
    var names = {};
    state.submissions.forEach(function (s) { if (s.farm) names[s.farm] = true; });
    return Object.keys(names).sort(function (a, b) { return a.localeCompare(b); });
  }

  function renderFarmPicker() {
    var farms = distinctFarms();
    var previous = state.selectedFarm;
    els.farmSelect.replaceChildren.apply(els.farmSelect, [el('option', { value: '', text: 'All farms' })]
      .concat(farms.map(function (name) { return el('option', { value: name, text: name }); })));
    if (previous && farms.indexOf(previous) === -1) state.selectedFarm = '';
    els.farmSelect.value = state.selectedFarm;

    var chips = [el('button', {
      type: 'button',
      class: 'chip' + (state.selectedFarm ? '' : ' active'),
      'data-farm': '',
      'aria-pressed': String(!state.selectedFarm),
      text: 'All farms',
      onclick: function () { selectFarm(''); }
    })].concat(farms.map(function (name) {
      var active = name === state.selectedFarm;
      return el('button', {
        type: 'button',
        class: 'chip' + (active ? ' active' : ''),
        'data-farm': name,
        'aria-pressed': String(active),
        text: name,
        onclick: function () { selectFarm(name); }
      });
    }));
    els.farmChips.replaceChildren.apply(els.farmChips, chips);
    els.farmActiveLabel.textContent = state.selectedFarm || 'All farms';
  }

  function selectFarm(name) {
    state.selectedFarm = name || '';
    els.farmSelect.value = state.selectedFarm;
    Array.prototype.forEach.call(els.farmChips.querySelectorAll('.chip'), function (chip) {
      var active = chip.getAttribute('data-farm') === state.selectedFarm;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
    els.farmActiveLabel.textContent = state.selectedFarm || 'All farms';
    renderList();
  }

  // --------------------------------------------------------------- list view
  function isoDate(date) {
    var parts = zonedParts(date);
    if (!parts) return '';
    return zonedDate(parts);
  }
  function currentWeekRange() {
    // Use Eastern "today" so the week matches the plant day, not the browser's.
    var p = zonedParts(new Date());
    var today = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), 12);
    var daysSinceMonday = (new Date(today).getUTCDay() + 6) % 7;
    var monday = new Date(today - daysSinceMonday * 86400000);
    var sunday = new Date(monday.getTime() + 6 * 86400000);
    return { from: isoDate(monday), to: isoDate(sunday) };
  }
  function activeRange() {
    var mode = els.period.value;
    if (mode === 'week') {
      var week = currentWeekRange();
      return week.from + ' → ' + week.to + ' (current week)';
    }
    if (mode === 'custom') {
      return (els.dateFrom.value || 'any date') + ' → ' + (els.dateTo.value || 'any date');
    }
    return 'all dates';
  }
  // Built once per refresh, so the list view does not scan every edit request
  // for every row.
  function buildPendingCounts() {
    var counts = new Map();
    state.editRequests.forEach(function (r) {
      var key = String(requestSubmissionId(r));
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    state.pendingBySubmission = counts;
  }
  function pendingCount(submission) {
    if (submission.id == null) return 0;
    return state.pendingBySubmission.get(String(submission.id)) || 0;
  }
  function filteredSubmissions() {
    var mode = els.period.value;
    var range = mode === 'week' ? currentWeekRange() : { from: '', to: '' };
    var from = mode === 'custom' ? els.dateFrom.value : range.from;
    var to = mode === 'custom' ? els.dateTo.value : range.to;
    var species = els.species.value;
    var farm = state.selectedFarm;
    var search = els.farmSearch.value.trim().toLowerCase();

    return state.submissions.filter(function (s) {
      if (from && s.date && s.date < from) return false;
      if (to && s.date && s.date > to) return false;
      if (species && s.species !== species) return false;
      if (farm && s.farm !== farm) return false; // exact farm from the picker
      if (search && s.farm.toLowerCase().indexOf(search) === -1) return false; // plus free-text search
      return true;
    });
  }
  function renderList() {
    var rows = filteredSubmissions();
    els.submissionsBody.replaceChildren.apply(els.submissionsBody, rows.map(function (s) {
      var pending = pendingCount(s);
      return el('tr', {}, [
        el('td', {}, [
          el('strong', { text: s.farm }),
          str(s.answers.contact_phone) ? el('div', { class: 'edit-meta', text: '☎ ' + s.answers.contact_phone }) : null
        ]),
        el('td', { text: s.date || '—' }),
        el('td', { text: speciesLabel(s.species) }),
        el('td', { class: 'num', text: String(num(s.answers.approx_birds)) }),
        el('td', {}, el('span', { class: 'status-pill ' + statusClass(s.status), text: s.status || 'Submitted' })),
        el('td', {}, pending
          ? el('span', { class: 'pill pending', text: 'Yes (' + pending + ')' })
          : el('span', { class: 'pill', text: 'No' })),
        el('td', { class: 'list-progress' }, (function () {
          var p = progressStats(s.id, s);
          return [
            progressBar(p.pct, p.submitted),
            el('span', {
              class: 'progress-caption',
              text: p.done + '/' + p.active + ' done' +
                (p.voided ? ' · ' + p.voided + ' void' : '') + ' · ' + p.pct + '%' +
                (p.submitted ? ' · Finalized' : '')
            })
          ];
        })()),
        el('td', {}, (function () {
          var row = state.progressBySubmission.get(String(s.id));
          return el('span', {
            class: 'progress-updated',
            text: row ? str(row.initials) + ' · ' + formatProgressStamp(row.updated_at) : '—',
            title: row ? str(row.updated_at) : ''
          });
        })()),
        el('td', {}, el('button', {
          type: 'button', class: 'btn btn-secondary btn-small', text: 'Open',
          onclick: function () { openDetail(s.id); }
        }))
      ]);
    }));
    els.listEmpty.classList.toggle('hidden', rows.length > 0);
    els.filterSummary.textContent = rows.length + ' of ' + state.submissions.length +
      ' cut sheet(s) · ' + activeRange() + ' · farm: ' + (state.selectedFarm || 'All farms') +
      (els.farmSearch.value.trim() ? ' · search: “' + els.farmSearch.value.trim() + '”' : '');
  }
  function openDetail(id) {
    state.current = state.submissions.find(function (s) { return String(s.id) === String(id); }) || null;
    if (state.current) setView('detail');
    else toast('This cut sheet is no longer available.', 'error');
  }

  // ------------------------------------------------------------- detail view
  function renderDetail() {
    var fresh = state.current && state.submissions.find(function (s) {
      return String(s.id) === String(state.current.id);
    });
    if (fresh) state.current = fresh;
    var s = state.current;
    if (!s) return;
    var a = s.answers;
    var turkey = s.species === 'turkey';

    var flow = turkey ? buildTurkeyFlow(a) : buildBroilerFlow(a);
    var content = [
      card('Cut sheet summary', null,
        makeTable(
          ['Farm', 'LOT #', 'Slaughter date', 'Species', 'Approx birds', 'Status', 'Contact phone'],
          [[s.farm, julianLot(s.date, s.farm), s.date || '—', speciesLabel(s.species),
            String(num(a.approx_birds)), s.status, str(a.contact_phone) || '—']]
        )),
      flow,
      buildOrgans(a, turkey ? 't' : 'b'),
      buildBoneParts(a, turkey ? 't' : 'b'),
      buildLabelsAndNotes(a),
      buildCutSheetEditCard(s)
    ];

    if (str(s.status) === 'pending_review') {
      var review = el('section', { class: 'card review-actions' }, [
        el('h3', { text: 'New farm — manager review required' }),
        el('p', { class: 'muted', text: 'First cut sheet for ' + s.farm +
          ' (' + str(a.contact_phone || 'no phone') + '). Approve to place it on the live cut-sheet list.' }),
        el('button', {
          type: 'button', class: 'btn btn-primary btn-small', text: 'Approve cut sheet',
          onClick: function () {
            callRpc('approve_cutsheet_submission', { p_id: s.id }, 'Cut sheet approved')
              .catch(function (err) { toast(err.message, 'error'); });
          }
        }),
        el('button', {
          type: 'button', class: 'btn btn-secondary btn-small', text: 'Reject',
          onClick: function () {
            var reason = window.prompt('Reason for rejection (optional):') || '';
            callRpc('reject_cutsheet_submission', { p_id: s.id, p_reason: reason }, 'Cut sheet rejected')
              .catch(function (err) { toast(err.message, 'error'); });
          }
        })
      ]);
      content.unshift(review);
    }

    var layout = el('div', { class: 'detail-layout' },
      el('div', { class: 'detail-main' }, content),
      buildProgressRail(s)
    );
    els.detailBody.replaceChildren(layout);
    els.detailHeading.textContent = s.farm + ' — ' + (s.date || 'No date') + ' (' + speciesLabel(s.species) + ')';
  }

  function countTable(items) {
    return makeTable(['Item', 'Birds'], items.map(function (item) {
      return [
        el('span', { class: item[2] ? 'primary' : '', text: item[1] }),
        el('span', { class: 'count', text: String(item[0]) })
      ];
    }));
  }

  function buildBroilerFlow(a) {
    var buckets = [
      ['b_cut_whole', '# Whole birds', true],
      ['b_cut_half', '# Half birds', true],
      ['b_cut_spatch', '# Spatch-cocked birds', true],
      ['b_cut_quarter', '# Quarter cut birds', true],
      ['b_cut_full', '# Full cut birds (' + (str(effectiveValue('b_wing_style', a)) === 'whole' ? 'whole wings' : 'split wings') + ')', true]
    ];
    var sum = 0;
    var items = buckets.map(function (b) {
      var count = num(effectiveValue(b[0], a));
      sum += count;
      return [count, b[1], b[2]];
    });
    var expected = num(effectiveValue('approx_birds', a));
    var matches = sum === expected;
    var diff = sum - expected;
    var pctRows = [
      ['Plain ground chicken', 'b_ground_plain_pct'],
      ['Hot Italian sausage', 'b_sausage_hot_italian_pct'],
      ['Sweet Italian sausage', 'b_sausage_sweet_italian_pct'],
      ['Breakfast sausage', 'b_sausage_breakfast_pct'],
      ['Chorizo sausage', 'b_sausage_chorizo_pct']
    ].map(function (p) {
      return [el('span', { text: p[0] }),
              el('span', { class: 'count', text: num(effectiveValue(p[1], a)) + '%' })];
    });

    var c = card('CUT INSTRUCTIONS',
      'number of birds for each cut option — follow the list in order',
      el('div', {
        class: 'flag ' + (matches ? 'ok' : 'bad'),
        text: matches
          ? '✓ Cut instructions total ' + sum + ' birds — matches approx birds (' + expected + ').'
          : '⚠ MISMATCH: cut instructions total ' + sum + ' birds but approx birds = ' + expected +
            ' (difference ' + (diff > 0 ? '+' : '') + diff + ').'
      }),
      countTable(items),
      makeTable(['Whole leg option', '# Birds'], [[
        el('span', { text: '# Birds Designated for Whole Legs' }),
        el('span', { class: 'count', text: String(num(effectiveValue('b_whole_leg', a))) })
      ]]),
      deboningBlocks(a, 'b'),
      el('h4', { text: 'Ground / sausage — % of birds' }),
      makeTable(['Product', '% of birds'], pctRows),
      makeTable(['Totals', 'Birds'], [[
        el('strong', { text: 'Total birds across cut instructions' }),
        el('span', { class: 'count', text: String(sum) })
      ], {
        className: 'total-row',
        cells: [
          el('strong', { text: 'Approx birds (from cut sheet)' }),
          el('span', { class: 'count', text: String(expected) })
        ]
      }])
    );
    c.classList.add('flow-card');
    return c;
  }

  function buildTurkeyFlow(a) {
    var whole = num(effectiveValue('t_whole_turkeys', a));
    var full = num(effectiveValue('t_full_cut', a));
    var other = [
      ['Plain ground turkey', 't_ground_plain_pct'],
      ['Hot Italian sausage', 't_sausage_hot_italian_pct'],
      ['Sweet Italian sausage', 't_sausage_sweet_italian_pct'],
      ['Breakfast sausage', 't_sausage_breakfast_pct'],
      ['Chorizo sausage', 't_sausage_chorizo_pct']
    ].map(function (p) {
      return [el('span', { text: p[0] }),
              el('span', { class: 'count', text: num(effectiveValue(p[1], a)) + '%' })];
    });

    var c = card('CUT INSTRUCTIONS',
      'number of birds for each cut option — follow the list in order',
      countTable([[whole, '# Whole turkeys', true], [full, '# Full cut turkeys', true]]),
      deboningBlocks(a, 't'),
      el('h4', { text: 'Ground / sausage — % of birds' }),
      makeTable(['Product', '% of birds'], other)
    );
    c.classList.add('flow-card');

    var packRows = [
      ['Breast packs', str(effectiveValue('t_breast_pack', a) || '1') + ' per bird',
        num(effectiveValue('t_breast_pack', a) || 1) * full + ' breast pack(s)'],
      ['Bone', str(effectiveValue('t_bone', a) || 'bone_in') === 'boneless' ? 'Boneless' : 'Bone-in',
        'applies to all ' + full + ' full-cut bird(s)'],
      ['Skin', str(effectiveValue('t_skin', a) || 'skin_on') === 'skinless' ? 'Skinless' : 'Skin-on',
        'applies to all ' + full + ' full-cut bird(s)'],
      ['Wings', str(effectiveValue('t_wings_pack', a) || '2') + ' packs per bird',
        num(effectiveValue('t_wings_pack', a) || 2) * full + ' wing pack(s)'],
      ['Thighs', str(effectiveValue('t_thighs_pack', a) || '2') + ' packs per bird',
        num(effectiveValue('t_thighs_pack', a) || 2) * full + ' thigh pack(s)'],
      ['Legs', str(effectiveValue('t_legs_pack', a) || '2') + ' packs per bird',
        num(effectiveValue('t_legs_pack', a) || 2) * full + ' leg pack(s)']
    ];
    c.append(el('h4', { text: 'Full-cut pack expectations — ' + full + ' bird(s)' }));
    c.append(makeTable(['Option', 'Selection', 'Expected for full cut'], packRows.map(function (r) {
      return r.map(function (v) { return el('span', { text: String(v) }); });
    })));
    return c;
  }

  function deboningBlocks(a, prefix) {
    var full = num(effectiveValue((prefix === 'b' ? 'b_cut_full' : 't_full_cut'), a));
    var drumGrind = num(effectiveValue(prefix + '_deboned_drumsticks', a));
    var thighGrind = num(effectiveValue(prefix + '_deboned_thighs', a));
    var thighRetail = num(effectiveValue(prefix + '_thighs_retail', a));
    var thighDeboned = thighGrind + thighRetail;
    var wholeLeg = num(effectiveValue('b_whole_leg', a));

    // Each deboned bird yields 2 boneless pieces, split by destination.
    var rows = [
      ['THIGHS', thighDeboned, thighDeboned * 2, thighGrind * 2, thighRetail * 2],
      ['DRUMSTICKS', drumGrind, drumGrind * 2, drumGrind * 2, 0]
    ];
    // Birds sent out with whole legs are not cut into separate thighs/drums.
    // Bone-in pieces come only from the remaining full-cut birds, two per bird.
    var separatedLegs = Math.max(0, full - wholeLeg);
    var boneInRows = [
      ['THIGHS', Math.max(0, separatedLegs - thighDeboned) * 2],
      ['DRUMSTICKS', Math.max(0, separatedLegs - drumGrind) * 2]
    ];
    if (prefix === 'b') boneInRows.push(['WHOLE LEGS', wholeLeg * 2]);
    return [
      el('h4', { text: 'Deboning services' }),
      el('p', { class: 'service-note', text: 'These services apply to birds already counted in the cut instructions above — do NOT add these bird counts to the bird total. Each deboned bird yields 2 pieces; DEBONE (# Pieces) is split between grinding and retail packs. Thigh bird counts combine both grinding and retail selections; drumsticks are deboned for grinding only. Whole-leg birds are removed from the bone-in thigh and drumstick counts below (two pieces per remaining full-cut bird).' }),
      makeTable(['Part', 'DEBONE (# Birds)', 'DEBONE (# Pieces)', '# PIECES (For Grinding)', '# PIECES (For Retail Packs)'],
        rows.map(function (r) {
          return [el('strong', { text: r[0] }),
                  el('span', { class: 'count', text: String(r[1]) }),
                  el('span', { class: 'count', text: String(r[2]) }),
                  el('span', { class: 'count', text: String(r[3]) }),
                  el('span', { class: 'count', text: String(r[4]) })];
        })),
      makeTable(['Part', '# PIECES BONE-IN'],
        boneInRows.map(function (r) {
          return [el('strong', { text: r[0] }),
                  el('span', { class: 'count', text: String(r[1]) })];
        }))
    ];
  }

  function buildOrgans(a, prefix) {
    var blocks = Object.keys(ORGAN_OPTIONS).filter(function (group) {
      return group.charAt(0) === prefix;
    }).map(function (group) {
      var organ = group.slice(2);
      var rows = ORGAN_OPTIONS[group].map(function (option) {
        return [el('span', { text: option[1] }),
                el('span', { class: 'count', text: num(effectiveValue(option[0], a)) + '%' })];
      });
      var total = ORGAN_OPTIONS[group].reduce(function (sum, option) {
        return sum + num(effectiveValue(option[0], a));
      }, 0);
      return el('div', { class: 'subcard' },
        el('h4', { text: ORGAN_TITLES[organ] + ' — ' + total + '% allocated' }),
        makeTable(['Option', '% of organ'], rows));
    });
    return card('Organs', '% of each organ by option',
      blocks,
      el('p', { class: 'legend', text: 'Percentages are the share of each organ assigned to that option. “Do not want back” ($0) means the farm declines the organ.' })
    );
  }

  function buildBoneParts(a, prefix) {
    var blocks = Object.keys(BONE_OPTIONS).filter(function (group) {
      return group.charAt(0) === prefix;
    }).map(function (group) {
      var part = group.slice(2);
      var rows = BONE_OPTIONS[group].map(function (option) {
        return [el('span', { text: option[1] }),
                el('span', { class: 'count', text: num(effectiveValue(option[0], a)) + '%' })];
      });
      var total = BONE_OPTIONS[group].reduce(function (sum, option) {
        return sum + num(effectiveValue(option[0], a));
      }, 0);
      return el('div', { class: 'subcard' },
        el('h4', { text: BONE_PART_TITLES[part] + ' — ' + total + '% allocated' }),
        makeTable(['Option', '% of part'], rows));
    });
    return card('Bone parts / by-products', '% of each part by option',
      blocks,
      el('p', { class: 'legend', text: 'Percentages are the share of each part assigned to that option. “Do not want back” ($0) means the farm declines the part.' })
    );
  }

  function buildLabelsAndNotes(a) {
    return card('Labels & notes', null,
      el('dl', { class: 'kv' },
        kv('Custom labels', displayValue('custom_labels', effectiveValue('custom_labels', a))),
        kv('Label text / instructions', str(a.custom_label_notes) || '—')
      ),
      el('h4', { text: 'General notes' }),
      el('div', { class: 'notes', text: str(a.notes) || '—' })
    );
  }

  // --------------------------------------------------- pending edit requests
  function renderEditBadge() {
    var count = state.editRequests.length;
    els.editBadge.textContent = String(count);
    els.editBadge.classList.toggle('hidden', count === 0);
  }

  function renderEdits() {
    var pending = state.editRequests.filter(function (r) { return str(r.status) === 'pending'; });
    els.editsBody.replaceChildren.apply(els.editsBody, pending.length
      ? pending.map(buildEditCard)
      : [el('p', { class: 'empty', text: 'No pending edit requests.' })]);
  }

  function collectKeys(original, proposed) {
    return KEY_ORDER.filter(function (k) { return hasOwn(original, k) || hasOwn(proposed, k); })
      .concat(Object.keys(proposed).filter(function (k) { return KEY_ORDER.indexOf(k) === -1; }).sort())
      .concat(Object.keys(original).filter(function (k) {
        return KEY_ORDER.indexOf(k) === -1 && !hasOwn(proposed, k);
      }).sort());
  }

  function buildEditCard(req) {
    var id = requestId(req);
    var submission = state.submissions.find(function (s) {
      return s.id != null && String(s.id) === String(requestSubmissionId(req));
    });
    var original = submission ? submission.answers : {};
    var proposed = parseAnswers(req.proposed_answers);
    var keys = collectKeys(original, proposed);
    var changed = keys.filter(function (k) {
      return !sameValue(effectiveValue(k, original), effectiveValue(k, proposed));
    });

    var rows = keys.map(function (k) {
      var o = effectiveValue(k, original);
      var p = effectiveValue(k, proposed);
      var isChanged = !sameValue(o, p);
      return {
        className: isChanged ? 'changed' : '',
        cells: [
          el('span', { class: 'field-name', text: labelFor(k) }),
          displayValue(k, o),
          displayValue(k, p),
          isChanged ? el('span', { class: 'pill pending', text: 'Changed' }) : ''
        ]
      };
    });

    var reasonInput = el('input', {
      type: 'text', placeholder: 'Reason for rejection…', 'aria-label': 'Reason for rejection'
    });
    var rejectBox = el('div', { class: 'reject-box hidden' }, [
      el('div', { class: 'field' }, [
        el('label', { text: 'Reason (required)' }),
        reasonInput
      ]),
      el('button', {
        type: 'button', class: 'btn btn-danger btn-small', text: 'Confirm reject',
        onclick: function () {
          var reason = reasonInput.value.trim();
          if (!reason) { toast('Please enter a rejection reason.', 'error'); reasonInput.focus(); return; }
          runRpcAction('reject', req, reason, this);
        }
      }),
      el('button', {
        type: 'button', class: 'btn btn-ghost btn-small', text: 'Cancel',
        onclick: function () { rejectBox.classList.add('hidden'); }
      })
    ]);

    var cardNode = el('article', { class: 'card edit-card' }, [
      el('div', { class: 'edit-head' }, [
        el('div', {}, [
          el('h3', { text: submission ? submission.farm : 'Unknown farm' }),
          el('div', { class: 'edit-meta', text:
            (submission ? submission.date + ' · ' + speciesLabel(submission.species) + ' · ' : '') +
            'Request: ' + String(id != null ? id : '—') }),
          el('div', { class: 'edit-meta', text: 'Client notes: ' + (str(req.notes) || '—') })
        ]),
        el('span', { class: 'pill pending', text: changed.length + ' field(s) changed' })
      ]),
      keys.length ? makeTable(['Field', 'Original answers', 'Proposed answers', ''], rows, 'diff')
        : el('p', { class: 'muted', text: 'No answer fields were included in this request.' }),
      el('div', { class: 'edit-actions' }, [
        el('button', {
          type: 'button', class: 'btn btn-primary btn-small', text: 'Approve',
          onclick: function () { runRpcAction('approve', req, '', this); }
        }),
        el('button', {
          type: 'button', class: 'btn btn-secondary btn-small', text: 'Reject…',
          onclick: function () { rejectBox.classList.remove('hidden'); reasonInput.focus(); }
        })
      ]),
      rejectBox
    ]);
    return cardNode;
  }

  function runRpcAction(action, req, reason, button) {
    var id = requestId(req);
    if (id == null) { toast('This request has no id; cannot ' + action + '.', 'error'); return; }
    var isApprove = action === 'approve';
    var endpoint = isApprove ? 'approve_cutsheet_edit' : 'reject_cutsheet_edit';
    var payload = isApprove
      ? { p_request_id: id }
      : { p_request_id: id, p_reason: reason };

    // Guard against double-submits while the RPC is in flight. The reject
    // confirm button lives in .reject-box, so disable within the whole card.
    var card = button.closest('.edit-card');
    function setDisabled(disabled) {
      if (!card) return;
      Array.prototype.forEach.call(card.querySelectorAll('button'), function (b) {
        b.disabled = disabled;
      });
    }
    setDisabled(true);
    callRpc(endpoint, payload, isApprove ? 'Edit request approved.' : 'Edit request rejected.')
      .catch(function (err) { toast('Action failed: ' + err.message, 'error'); })
      .finally(function () { setDisabled(false); });
  }

  // ------------------------------------------------------------ ERP: helpers
  function embedded(row, key) {
    var value = row && row[key];
    if (Array.isArray(value)) return value[0] || null;
    return value || null;
  }
  function erpProductById(id) {
    return state.products.find(function (p) { return p.id === id; }) || null;
  }
  function templateFor(product) {
    if (!product) return null;
    var direct = embedded(product, 'label_templates');
    if (direct && direct.id) return direct;
    return state.labelTemplates.find(function (t) { return t.id === product.label_template_id; }) || null;
  }
  function field(id) {
    var node = document.getElementById(id);
    return node ? node.value : '';
  }
  function formatWeightLb(grams) {
    return (num(grams) / 453.59237).toFixed(2) + ' lb';
  }
  function fillSelect(select, options, selected, blankText) {
    var nodes = [el('option', { value: '', text: blankText })].concat(options.map(function (o) {
      return el('option', { value: o.value, text: o.text });
    }));
    select.replaceChildren.apply(select, nodes);
    select.value = selected || '';
  }
  function restWrite(path, method, body, success, done) {
    apiFetch(SUPABASE_URL + '/rest/v1/' + path, {
      method: method,
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(body)
    }).then(function (res) { return readJson(res); }).then(function (rows) {
      toast(success, 'success');
      if (done && rows && rows[0]) done(rows[0]);
      return refreshAll();
    }).catch(function (err) { toast('Save failed: ' + err.message, 'error'); });
  }

  // Groups classify SKUs the same way the VistaTrac Product Master "Groups"
  // list does. The list is master data; assigning a group is part of the SKU form.
  function groupNameFor(product) {
    var group = embedded(product, 'product_groups');
    if (group && group.name) return group.name;
    group = state.productGroups.find(function (g) { return g.id === product.group_id; });
    return group ? group.name : '—';
  }

  function buildGroupsCard() {
    var selected = state.productGroups.find(function (g) { return g.id === state.selectedGroupId; }) || null;
    var rows = state.productGroups.map(function (g) {
      var count = state.products.filter(function (p) { return p.group_id === g.id; }).length;
      return { cells: [
        el('div', { class: 'button-row' },
          el('button', {
            type: 'button', class: 'btn btn-small',
            text: selected && selected.id === g.id ? 'Editing' : 'Edit',
            onclick: function () { startGroupEdit(g); }
          }),
          el('button', {
            type: 'button', class: 'btn btn-small', text: 'Delete',
            onclick: function () { deleteGroup(g); }
          })
        ),
        el('strong', { text: g.name }),
        String(count)
      ] };
    });
    var form = el('div', {},
      el('div', { class: 'erp-form' },
        el('div', { class: 'field' }, el('label', { text: 'Description', for: 'erp-group-name' }),
          el('input', { id: 'erp-group-name', value: selected ? selected.name : '',
            maxlength: 64, placeholder: 'e.g. CUTS' }))),
      el('div', { class: 'button-row' },
        el('button', { type: 'button', class: 'btn btn-primary',
          text: selected ? 'Save group' : 'Add product group', onclick: saveGroup }),
        selected ? el('button', { type: 'button', class: 'btn btn-secondary',
          text: 'New group', onclick: cancelGroupEdit }) : null
      )
    );
    return card('Product groups', 'classify SKUs',
      makeTable(['', 'Description', 'Products'], rows, 'compact'), form);
  }

  function startGroupEdit(group) {
    state.selectedGroupId = group.id;
    renderLabels();
    var input = document.getElementById('erp-group-name');
    if (input) { input.focus(); input.select(); }
  }

  function cancelGroupEdit() {
    state.selectedGroupId = '';
    renderLabels();
  }

  function saveGroup() {
    var name = field('erp-group-name').trim();
    if (!name) { toast('Enter a group description.', 'error'); return; }
    if (state.selectedGroupId) {
      restWrite('product_groups?id=eq.' + encodeURIComponent(state.selectedGroupId), 'PATCH',
        { name: name }, 'Product group saved.', function () { state.selectedGroupId = ''; });
    } else {
      restWrite('product_groups', 'POST', { name: name }, 'Product group added.');
    }
  }

  function saveCustomer() {
    var name = field('erp-customer-name').trim();
    var code = field('erp-customer-code').trim();
    if (!name || !code) { toast('Customer name and producer code are required.', 'error'); return; }
    restWrite('customers', 'POST', { name: name, code: code, active: true },
      'Customer added.');
  }

  function deleteGroup(group) {
    var count = state.products.filter(function (p) { return p.group_id === group.id; }).length;
    var message = 'Delete group "' + group.name + '"?';
    if (count) message += '\n\n' + count + ' product(s) use this group and will become unassigned.';
    if (!window.confirm(message)) return;
    if (state.selectedGroupId === group.id) state.selectedGroupId = '';
    apiFetch(SUPABASE_URL + '/rest/v1/product_groups?id=eq.' + encodeURIComponent(group.id), {
      method: 'DELETE', headers: { Prefer: 'return=minimal' }
    }).then(function (res) { return readJson(res); }).then(function () {
      toast('Product group deleted.', 'success');
      return refreshAll();
    }).catch(function (err) { toast('Delete failed: ' + err.message, 'error'); });
  }

  // --------------------------------------------------------- ERP: labels tab
  function renderLabels() {
    if (!els.labelsBody) return;
    var groupsCard = buildGroupsCard();
    if (!state.products.length) {
      els.labelsBody.replaceChildren(
        card('No SKUs yet', null,
          el('p', { class: 'muted' }, 'Apply the ERP migrations, then add a customer, label template, logo and product through the editor below.')),
        groupsCard
      );
      return;
    }

    var selected = erpProductById(state.selectedProductId) || state.products[0];
    state.selectedProductId = selected ? selected.id : '';
    var template = templateFor(selected);
    if (!state.selectedTemplateId && template) state.selectedTemplateId = template.id;
    var activeTemplate = state.labelTemplates.find(function (t) { return t.id === state.selectedTemplateId; }) || template;

    var listRows = state.products.map(function (p) {
      return {
        cells: [
          el('strong', { text: p.sku || '—' }),
          p.name || '—',
          groupNameFor(p),
          p.target_net_g != null ? Number(p.target_net_g).toFixed(0) + ' g' : '—',
          p.is_active ? 'Active' : 'Inactive',
          p.is_internal ? 'Internal' : 'Customer',
          el('button', {
            type: 'button', class: 'btn btn-small' + (p.id === selected.id ? ' btn-primary' : ''),
            text: p.id === selected.id ? 'Editing' : 'Edit',
            onclick: function () { state.selectedProductId = p.id; state.selectedTemplateId = ''; renderLabels(); }
          })
        ]
      };
    });

    var groupOptions = state.productGroups.map(function (g) {
      return { value: g.id, text: g.name };
    });
    var templateOptions = state.labelTemplates.map(function (t) {
      return { value: t.id, text: t.name + ' v' + t.version +
        ' [' + (t.kind || 'retail') + ']' +
        (t.is_approved ? ' (approved)' : '') };
    });
    var assetOptions = state.labelAssets.map(function (a) { return { value: a.id, text: a.name }; });
    var activeAsset = state.labelAssets.find(function (a) { return a.id === field('erp-logo-select'); }) || state.labelAssets[0];

    var customerRows = state.customers.map(function (c) {
      var select = el('select', { id: 'customer-logo-' + c.id });
      fillSelect(select, assetOptions, c.logo_asset_id || '', 'No logo');
      select.addEventListener('change', function () {
        restWrite('customers?id=eq.' + encodeURIComponent(c.id), 'PATCH',
          { logo_asset_id: select.value || null }, 'Customer logo saved.');
      });
      return { cells: [
        el('strong', { text: c.name }), c.code || '—', select
      ] };
    });
    var customerForm = el('div', { class: 'erp-form' },
      el('div', { class: 'field' }, el('label', { text: 'Name', for: 'erp-customer-name' }),
        el('input', { id: 'erp-customer-name', maxlength: 80, placeholder: 'e.g. Chicory Hill Farm' })),
      el('div', { class: 'field' }, el('label', { text: 'Producer code', for: 'erp-customer-code' }),
        el('input', { id: 'erp-customer-code', maxlength: 8, placeholder: 'e.g. 103' })),
      el('div', { class: 'field' }, el('button', {
        type: 'button', class: 'btn btn-primary', text: 'Add customer', onclick: saveCustomer
      }))
    );

    var productForm = el('div', { class: 'erp-form' },
      el('div', { class: 'field' }, el('label', { text: 'SKU', for: 'erp-sku' }),
        el('input', { id: 'erp-sku', value: selected ? selected.sku : '', maxlength: 64 })),
      el('div', { class: 'field' }, el('label', { text: 'Product name', for: 'erp-name' }),
        el('input', { id: 'erp-name', value: selected ? selected.name : '', maxlength: 120 })),
      el('div', { class: 'field' }, el('label', { text: 'Group', for: 'erp-group' }),
        (function () {
          var select = el('select', { id: 'erp-group' });
          fillSelect(select, groupOptions, selected ? selected.group_id : '', 'No group');
          return select;
        })()),
      el('div', { class: 'field' }, el('label', { text: 'Species', for: 'erp-species' }),
        (function () {
          var select = el('select', { id: 'erp-species' });
          fillSelect(select, [{ value: 'broiler', text: 'Broiler' }, { value: 'turkey', text: 'Turkey' }],
            selected ? selected.species : '', 'Either / none');
          return select;
        })()),
      el('div', { class: 'field' }, el('label', { text: 'Target net weight (g)', for: 'erp-target' }),
        el('input', { id: 'erp-target', type: 'number', step: '1', min: '1', value: selected ? selected.target_net_g : '1000' })),
      el('div', { class: 'field' }, el('label', { text: 'Tolerance (g)', for: 'erp-tolerance' }),
        el('input', { id: 'erp-tolerance', type: 'number', step: '1', min: '0', value: selected ? selected.tolerance_g : '50' })),
      el('div', { class: 'field' }, el('label', { text: 'Tare (g)', for: 'erp-tare' }),
        el('input', { id: 'erp-tare', type: 'number', step: '1', min: '0', value: selected ? selected.default_tare_g : '0' })),
      el('div', { class: 'field' }, el('label', { text: 'Units per case', for: 'erp-case' }),
        el('input', { id: 'erp-case', type: 'number', step: '1', min: '1', value: selected ? (selected.units_per_case || 1) : 1 })),
      el('div', { class: 'field' }, el('label', { text: 'Label template', for: 'erp-template-select' }),
        (function () {
          var select = el('select', { id: 'erp-template-select' });
          fillSelect(select, templateOptions, selected ? selected.label_template_id : '', 'No template');
          return select;
        })()),
      el('div', { class: 'field full' }, el('label', { text: 'Description', for: 'erp-description' }),
        el('input', { id: 'erp-description', value: selected ? selected.description : '', maxlength: 200 })),
      el('div', { class: 'field full' }, el('label', { text: 'Ingredients', for: 'erp-ingredients' }),
        el('input', { id: 'erp-ingredients', value: selected ? selected.ingredients : '', maxlength: 300 })),
      el('label', { class: 'checkline', for: 'erp-active' },
        el('input', { id: 'erp-active', type: 'checkbox', checked: !selected || !!selected.is_active }),
        ' Active (station can weigh this SKU)'),
      el('label', { class: 'checkline', for: 'erp-internal' },
        el('input', { id: 'erp-internal', type: 'checkbox', checked: !!(selected && selected.is_internal) }),
        ' Internal label (not customer-facing)')
    );

    var templateForm = el('div', { class: 'erp-form' },
      el('div', { class: 'field' }, el('label', { text: 'Template', for: 'erp-template-name-select' }),
        (function () {
          var select = el('select', { id: 'erp-template-name-select' });
          fillSelect(select, templateOptions, activeTemplate ? activeTemplate.id : '', 'New template');
          return select;
        })()),
      el('div', { class: 'field' }, el('label', { text: 'Type', for: 'erp-template-kind' }),
        (function () {
          var select = el('select', { id: 'erp-template-kind' });
          fillSelect(select, [
            { value: 'retail', text: 'Retail (one per unit)' },
            { value: 'case', text: 'Case (one per finished case)' },
            { value: 'internal', text: 'Internal (not customer-facing)' }
          ], activeTemplate ? activeTemplate.kind : 'retail', 'Retail');
          return select;
        })()),
      el('div', { class: 'field' }, el('label', { text: 'Template name', for: 'erp-template-name' }),
        el('input', { id: 'erp-template-name', value: activeTemplate ? activeTemplate.name : '', maxlength: 64,
          placeholder: 'e.g. 1 lb retail label' })),
      el('div', { class: 'field' }, el('label', { text: 'Current version', for: 'erp-template-version' }),
        el('input', { id: 'erp-template-version', value: activeTemplate ? activeTemplate.version : '0', readonly: true })),
      el('div', { class: 'field full' }, el('label', { text: 'ZPL template ({{NET_WEIGHT_DISPLAY}}, {{LOT_CODE}}, {{LOGO}} …)', for: 'erp-template-zpl' }),
        el('textarea', { id: 'erp-template-zpl', rows: 12, class: 'mono' }, activeTemplate ? activeTemplate.zpl : '^XA\n^FO40,40^A0N,40,40^FH^FD{{PRODUCT_NAME}}^FS\n^FO40,120^A0N,60,60^FH^FDNET WT {{NET_WEIGHT_DISPLAY}}^FS\n^XZ')),
      el('p', { class: 'fine-print' },
        'Saving creates a new, unapproved version. Approve it before a station will print it.'),
      el('div', { class: 'button-row' },
        el('button', { type: 'button', class: 'btn btn-primary', text: 'Save new version', onclick: saveTemplateVersion }),
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Approve selected version', onclick: approveTemplate })
      )
    );

    var logoForm = el('div', { class: 'erp-form' },
      el('div', { class: 'field' }, el('label', { text: 'Logo asset', for: 'erp-logo-select' }),
        (function () {
          var select = el('select', { id: 'erp-logo-select' });
          fillSelect(select, assetOptions, activeAsset ? activeAsset.id : '', 'New logo');
          return select;
        })()),
      el('div', { class: 'field' }, el('label', { text: 'Name', for: 'erp-logo-name' }),
        el('input', { id: 'erp-logo-name', value: activeAsset ? activeAsset.name : 'DEFAULT', maxlength: 64 })),
      el('div', { class: 'field' }, el('label', { text: 'Width (dots)', for: 'erp-logo-width' }),
        el('input', { id: 'erp-logo-width', type: 'number', min: 16, max: 600, value: 240 })),
      el('div', { class: 'field full' }, el('label', { text: 'ZPL ^GF snippet', for: 'erp-logo-snippet' }),
        el('textarea', { id: 'erp-logo-snippet', rows: 5, class: 'mono' }, activeAsset ? activeAsset.zpl_snippet : '')),
      el('div', { class: 'field full' }, el('label', { text: 'Convert a PNG to a ZPL graphic', for: 'erp-logo-file' }),
        el('input', { id: 'erp-logo-file', type: 'file', accept: 'image/png' })),
      el('div', { class: 'button-row' },
        el('button', { type: 'button', class: 'btn btn-secondary', text: 'Convert PNG → ZPL', onclick: convertLogo }),
        el('button', { type: 'button', class: 'btn btn-primary', text: 'Save logo', onclick: saveLogo })
      )
    );

    els.labelsBody.replaceChildren(
      card('Products (SKUs)', '(click Edit to load a product)',
        makeTable(['SKU', 'Name', 'Group', 'Target', 'Status', 'Label', ''], listRows, 'compact')),
      groupsCard,
      card('Customers', 'producer codes and logos',
        makeTable(['Customer', 'Code', 'Logo'], customerRows, 'compact'), customerForm),
      card('Edit product', selected ? selected.sku : 'New', productForm,
        el('p', { class: 'fine-print' },
          (selected && selected.is_internal
            ? 'Internal SKU: uses the shared internal label, not a customer-facing label. '
            : 'Retail label: one per weighed unit. ') +
          'Case label: printed automatically every ' +
          (selected ? String(selected.units_per_case || 1) : 'case-pack') +
          ' units using the shared approved case template.'),
        el('div', { class: 'button-row' },
          el('button', { type: 'button', class: 'btn btn-primary', text: 'Save product', onclick: saveProduct }),
          el('button', { type: 'button', class: 'btn btn-secondary', text: 'New product', onclick: function () {
            state.selectedProductId = ''; state.selectedTemplateId = ''; renderLabels();
          } }))),
      card('Label templates', 'versioned ZPL', templateForm),
      card('Logo assets', '^GF graphic snippets', logoForm)
    );
  }

  function saveProduct() {
    var sku = field('erp-sku').trim();
    var name = field('erp-name').trim();
    var target = num(field('erp-target'));
    if (!sku || !name || target <= 0) { toast('SKU, name and a positive target weight are required.', 'error'); return; }
    var tolerance = num(field('erp-tolerance'));
    if (tolerance > target) { toast('Tolerance cannot exceed the target weight.', 'error'); return; }
    var body = {
      sku: sku,
      name: name,
      group_id: field('erp-group') || null,
      species: field('erp-species') || null,
      description: field('erp-description').trim(),
      ingredients: field('erp-ingredients').trim(),
      target_net_g: target,
      tolerance_g: tolerance,
      default_tare_g: num(field('erp-tare')),
      units_per_case: Math.max(1, Math.round(num(field('erp-case')) || 1)),
      label_template_id: field('erp-template-select') || null,
      is_active: document.getElementById('erp-active').checked,
      is_internal: document.getElementById('erp-internal').checked
    };
    if (state.selectedProductId) {
      restWrite('products?id=eq.' + encodeURIComponent(state.selectedProductId), 'PATCH', body,
        'Product saved. Stations pick it up on their next refresh.');
    } else {
      restWrite('products', 'POST', body, 'Product created.',
        function (row) { state.selectedProductId = row.id; });
    }
  }

  function saveTemplateVersion() {
    var name = field('erp-template-name').trim();
    var zpl = field('erp-template-zpl');
    if (!name || zpl.length < 20) { toast('Give the template a name and valid ZPL.', 'error'); return; }
    var version = 1;
    state.labelTemplates.forEach(function (t) {
      if (t.name === name) version = Math.max(version, num(t.version) + 1);
    });
    restWrite('label_templates', 'POST', {
      name: name, zpl: zpl, version: version, is_approved: false,
      kind: field('erp-template-kind') || 'retail'
    }, 'Version ' + version + ' saved (unapproved).', function (row) {
      state.selectedTemplateId = row.id;
    });
  }

  function approveTemplate() {
    var id = state.selectedTemplateId;
    var template = state.labelTemplates.find(function (t) { return t.id === id; });
    if (!template) { toast('Select a template version first.', 'error'); return; }
    var body = { is_approved: true, approved_by: storeGet(EMAIL_KEY) || 'manager',
      approved_at: new Date().toISOString() };
    apiFetch(SUPABASE_URL + '/rest/v1/label_templates?id=eq.' + encodeURIComponent(id), {
      method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(body)
    }).then(function (res) { return readJson(res); }).then(function () {
      return apiFetch(SUPABASE_URL + '/rest/v1/label_templates?name=eq.' + encodeURIComponent(template.name) +
        '&id=neq.' + encodeURIComponent(id), {
          method: 'PATCH', headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ is_approved: false })
        });
    }).then(function (res) { return readJson(res); }).then(function () {
      toast('Template version approved. Stations pick it up on their next refresh.', 'success');
      return refreshAll();
    }).catch(function (err) { toast('Approval failed: ' + err.message, 'error'); });
  }

  function saveLogo() {
    var name = field('erp-logo-name').trim();
    var snippet = field('erp-logo-snippet').trim();
    if (!name || !snippet) { toast('Logo name and ZPL snippet are required.', 'error'); return; }
    var body = { name: name, kind: 'zpl_graphic', zpl_snippet: snippet, data_base64: null };
    var id = field('erp-logo-select');
    if (id) {
      restWrite('label_assets?id=eq.' + encodeURIComponent(id), 'PATCH', body, 'Logo saved.');
    } else {
      restWrite('label_assets', 'POST', body, 'Logo created.');
    }
  }

  function convertLogo() {
    var input = document.getElementById('erp-logo-file');
    var file = input && input.files && input.files[0];
    if (!file) { toast('Choose a PNG file first.', 'error'); return; }
    var width = Math.max(16, Math.min(600, Math.round(num(field('erp-logo-width')) || 240)));
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var height = Math.max(1, Math.round(img.height * width / img.width));
        var canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        var ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        var data = ctx.getImageData(0, 0, width, height).data;
        var bytesPerRow = Math.ceil(width / 8);
        var hex = '';
        for (var y = 0; y < height; y++) {
          var bits = '';
          for (var x = 0; x < width; x++) {
            var i = (y * width + x) * 4;
            var lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            bits += lum < 128 ? '1' : '0';
          }
          while (bits.length % 8) bits += '0';
          for (var b = 0; b < bits.length; b += 8) {
            hex += ('0' + parseInt(bits.slice(b, b + 8), 2).toString(16)).slice(-2);
          }
        }
        var snippet = '^GFA,' + (hex.length / 2) + ',' + bytesPerRow + ',' + height + ',' + hex + '^FS';
        var target = document.getElementById('erp-logo-snippet');
        if (target) target.value = snippet;
        toast('Logo converted. Save it, then save a new label template version.', 'success');
      };
      img.onerror = function () { toast('Could not read that image.', 'error'); };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  // ------------------------------------------------- ERP: production report
  function traceRows() {
    return state.weighRows.slice();
  }
  function traceDate(row) {
    var parts = zonedParts(row.weighed_at);
    return parts ? zonedDate(parts) : '—';
  }
  function casePack(sku) {
    var product = state.products.find(function (p) { return p.sku === sku; });
    return Math.max(1, Math.round(num(product && product.units_per_case) || 1));
  }

  function renderTrace() {
    if (!els.traceBody) return;
    var rows = traceRows();
    if (!rows.length) {
      els.traceSummary.replaceChildren();
      els.traceBody.replaceChildren(card('No production logs',
        el('p', { class: 'muted' }, 'No weigh events match these filters. Weigh events appear here after a station prints and logs a label.')));
      return;
    }

    var totalUnits = rows.length;
    var totalWeight = rows.reduce(function (sum, r) { return sum + num(r.net_g); }, 0);
    var totalCases = rows.reduce(function (sum, r) { return sum + 1 / casePack(r.sku); }, 0);
    els.traceSummary.replaceChildren(
      el('div', { class: 'erp-summary' },
        el('div', { class: 'stat' }, el('span', { class: 'stat-value', text: String(totalUnits) }),
          el('span', { class: 'stat-label', text: 'Units' })),
        el('div', { class: 'stat' }, el('span', { class: 'stat-value', text: totalCases.toFixed(2) }),
          el('span', { class: 'stat-label', text: 'Cases' })),
        el('div', { class: 'stat' }, el('span', { class: 'stat-value', text: formatWeightLb(totalWeight) }),
          el('span', { class: 'stat-label', text: 'Total net weight' })),
        el('div', { class: 'stat' }, el('span', { class: 'stat-value', text: new Set(rows.map(function (r) { return r.lot_code || '—'; })).size.toString() }),
          el('span', { class: 'stat-label', text: 'Lot codes' }))
      ));

    var groups = {};
    rows.forEach(function (r) {
      var key = traceDate(r) + '|' + (r.sku || '—') + '|' + (r.lot_code || '—');
      if (!groups[key]) groups[key] = { date: traceDate(r), sku: r.sku || '—',
        name: r.product_name || '—', customer: r.customer_name || '—',
        lot: r.lot_code || '—', run: r.run_code || '—', units: 0, weight: 0 };
      groups[key].units += 1;
      groups[key].weight += num(r.net_g);
    });
    var groupRows = Object.keys(groups).sort().map(function (key) {
      var g = groups[key];
      return {
        cells: [g.date, g.sku + ' — ' + g.name, g.customer, g.lot, g.run,
          String(g.units), (g.units / casePack(g.sku)).toFixed(2), formatWeightLb(g.weight)]
      };
    });

    var detailRows = rows.slice(0, 1000).map(function (r) {
      return { cells: [
        formatTempTime(r.weighed_at, true), r.sku || '—', r.product_name || '—',
        r.customer_name || '—', r.lot_code || '—', r.run_code || '—',
        formatWeightLb(r.net_g), r.printed_barcode || '—', r.station_code || '—',
        r.operator_initials || '—'
      ] };
    });

    els.traceBody.replaceChildren(
      card('By date / SKU / lot',
        el('p', { class: 'muted' }, 'Cases use each SKU\'s units-per-case setting.'),
        makeTable(['Date', 'SKU / product', 'Customer', 'Lot', 'Run', 'Units', 'Cases', 'Total weight'], groupRows, 'compact')),
      card('Weigh events', rows.length + ' matching',
        makeTable(['Time (ET)', 'SKU', 'Product', 'Customer', 'Lot', 'Run', 'Net weight', 'Barcode', 'Station', 'Operator'], detailRows, 'compact'))
    );
  }

  function applyTraceFilters() {
    state.traceFrom = field('trace-from');
    state.traceTo = field('trace-to');
    state.traceSku = field('trace-sku').trim();
    state.traceLot = field('trace-lot').trim();
    fetchWeighTrace().then(renderTrace).catch(function (err) {
      toast('Report failed: ' + err.message, 'error');
    });
  }

  function exportTraceCsv() {
    var rows = traceRows();
    if (!rows.length) { toast('Nothing to export for these filters.', 'error'); return; }
    var header = ['weighed_at', 'sku', 'product', 'customer', 'lot_code', 'run_code',
      'net_g', 'printed_barcode', 'station', 'operator'];
    var lines = [header.join(',')].concat(rows.map(function (r) {
      return [r.weighed_at, r.sku, r.product_name, r.customer_name, r.lot_code, r.run_code,
        r.net_g, r.printed_barcode, r.station_code, r.operator_initials]
        .map(function (v) { return '"' + str(v).replace(/"/g, '""') + '"'; }).join(',');
    }));
    var blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var link = el('a', { href: URL.createObjectURL(blob),
      download: 'production-trace-' + new Date().toISOString().slice(0, 10) + '.csv' });
    document.body.append(link);
    link.click();
    link.remove();
    toast('CSV exported. Server-side audited exports can be added later.', 'success');
  }

  // --------------------------------------------------------------- bootstrap
  function wireEvents() {
    els.loginForm.addEventListener('submit', function (event) {
      event.preventDefault();
      hideInline(els.loginError);
      els.loginSubmit.disabled = true;
      var email = els.loginEmail.value.trim();
      var password = els.loginPassword.value;
      signIn(email, password).then(function () {
        els.loginPassword.value = '';
        showApp();
        return refreshAll();
      }).catch(function (err) {
        showInline(els.loginError, err.message || 'Sign-in failed.');
      }).finally(function () { els.loginSubmit.disabled = false; });
    });

    els.signOut.addEventListener('click', function () { signOut('Signed out.'); });
    els.refreshList.addEventListener('click', function () { refreshAll(); });
    els.refreshEdits.addEventListener('click', function () { refreshAll(); });
    els.refreshHaccp.addEventListener('click', function () { refreshAll(); });
    els.haccpDate.addEventListener('change', renderHaccp);

    els.refreshTemp.addEventListener('click', function () { refreshAll(); });
    els.tempFrom.addEventListener('change', function () { state.tempRangeTouched = true; fetchTempReadings().then(renderTemp).catch(function () {}); });
    els.tempTo.addEventListener('change', function () { state.tempRangeTouched = true; fetchTempReadings().then(renderTemp).catch(function () {}); });
    els.tempDevice.addEventListener('change', function () { fetchTempReadings().then(renderTemp).catch(function () {}); });
    els.tempChannel.addEventListener('change', renderTemp);
    els.tempExport.addEventListener('click', exportTempCsv);
    els.tempDeviceForm.addEventListener('submit', registerTempDevice);
    els.haccpDownloadMonth.addEventListener('click', function () {
      var month = str(els.haccpDate.value).slice(0, 7);
      var logs = state.haccpLogs.filter(function (r) { return str(r.log_date).slice(0, 7) === month; });
      if (!logs.length) { toast('No HACCP logs for that month.', 'error'); return; }
      downloadHaccp(logs, 'HACCP-' + month + '.html');
    });
    els.detailBack.addEventListener('click', function () { setView('list'); });

    ['tab-list', 'tab-detail', 'tab-edits', 'tab-haccp', 'tab-temp',
      'tab-labels', 'tab-trace'].forEach(function (id) {
      els[id].addEventListener('click', function () { setView(els[id].getAttribute('data-view')); });
    });

    els.refreshLabels.addEventListener('click', function () { refreshAll().then(renderLabels); });
    els.refreshTrace.addEventListener('click', function () { refreshAll().then(renderTrace); });
    els.traceApply.addEventListener('click', applyTraceFilters);
    els.traceClear.addEventListener('click', function () {
      ['trace-from', 'trace-to', 'trace-sku', 'trace-lot'].forEach(function (id) {
        var node = document.getElementById(id);
        if (node) node.value = '';
      });
      applyTraceFilters();
    });
    els.traceExport.addEventListener('click', exportTraceCsv);

    els.period.addEventListener('change', function () {
      els.customRange.classList.toggle('hidden', els.period.value !== 'custom');
      renderList();
    });
    els.dateFrom.addEventListener('change', renderList);
    els.dateTo.addEventListener('change', renderList);
    els.species.addEventListener('change', renderList);
    els.farmSearch.addEventListener('input', renderList);
    els.farmSelect.addEventListener('change', function () { selectFarm(els.farmSelect.value); });
  }

  registerServiceWorker();

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () {
        // Offline shell is optional; the dashboard still works online without it.
      });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    els = {
      loginScreen: document.getElementById('login-screen'),
      appScreen: document.getElementById('app-screen'),
      loginForm: document.getElementById('login-form'),
      loginEmail: document.getElementById('login-email'),
      loginPassword: document.getElementById('login-password'),
      loginSubmit: document.getElementById('login-submit'),
      loginError: document.getElementById('login-error'),
      configWarning: document.getElementById('config-warning'),
      signedInAs: document.getElementById('signed-in-as'),
      signOut: document.getElementById('sign-out'),
      toast: document.getElementById('toast'),
      'tab-list': document.getElementById('tab-list'),
      'tab-detail': document.getElementById('tab-detail'),
      'tab-edits': document.getElementById('tab-edits'),
      'tab-haccp': document.getElementById('tab-haccp'),
      'tab-temp': document.getElementById('tab-temp'),
      'view-list': document.getElementById('view-list'),
      'view-detail': document.getElementById('view-detail'),
      'view-edits': document.getElementById('view-edits'),
      'view-haccp': document.getElementById('view-haccp'),
      'view-temp': document.getElementById('view-temp'),
      detailBody: document.getElementById('detail-body'),
      detailHeading: document.getElementById('detail-heading'),
      detailBack: document.getElementById('detail-back'),
      refreshList: document.getElementById('refresh-list'),
      refreshEdits: document.getElementById('refresh-edits'),
      listError: document.getElementById('list-error'),
      editsError: document.getElementById('edits-error'),
      listEmpty: document.getElementById('list-empty'),
      submissionsBody: document.getElementById('submissions-body'),
      filterSummary: document.getElementById('filter-summary'),
      period: document.getElementById('filter-period'),
      customRange: document.getElementById('custom-range'),
      dateFrom: document.getElementById('filter-date-from'),
      dateTo: document.getElementById('filter-date-to'),
      species: document.getElementById('filter-species'),
      farmSelect: document.getElementById('filter-farm-select'),
      farmChips: document.getElementById('farm-chips'),
      farmActiveLabel: document.getElementById('farm-active-label'),
      farmSearch: document.getElementById('filter-farm'),
      editsBody: document.getElementById('edits-body'),
      editBadge: document.getElementById('edit-badge'),
      haccpDate: document.getElementById('haccp-date'),
      haccpForms: document.getElementById('haccp-forms'),
      haccpInfrequentForms: document.getElementById('haccp-infrequent-forms'),
      haccpHistory: document.getElementById('haccp-history'),
      haccpError: document.getElementById('haccp-error'),
      refreshHaccp: document.getElementById('refresh-haccp'),
      haccpDownloadMonth: document.getElementById('haccp-download-month'),
      refreshTemp: document.getElementById('refresh-temp'),
      tempFrom: document.getElementById('temp-from'),
      tempTo: document.getElementById('temp-to'),
      tempDevice: document.getElementById('temp-device'),
      tempChannel: document.getElementById('temp-channel'),
      tempError: document.getElementById('temp-error'),
      tempChart: document.getElementById('temp-chart'),
      tempEmpty: document.getElementById('temp-empty'),
      tempSummary: document.getElementById('temp-summary'),
      tempHistory: document.getElementById('temp-history'),
      tempExport: document.getElementById('temp-export'),
      tempDeviceForm: document.getElementById('temp-device-form'),
      tempDeviceError: document.getElementById('temp-device-error'),
      tempDeviceOk: document.getElementById('temp-device-ok'),
      tdEui: document.getElementById('td-eui'),
      tdLabel: document.getElementById('td-label'),
      tdLocation: document.getElementById('td-location'),
      tdDecoder: document.getElementById('td-decoder'),
      tdProbe: document.getElementById('td-probe'),
      tdLabel1: document.getElementById('td-label-1'),
      tdLabel2: document.getElementById('td-label-2'),
      tdCalRef: document.getElementById('td-cal-ref'),
      tdCalDue: document.getElementById('td-cal-due'),
      tdMin1: document.getElementById('td-min-1'),
      tdMax1: document.getElementById('td-max-1'),
      tdMin2: document.getElementById('td-min-2'),
      tdMax2: document.getElementById('td-max-2'),
      tdSubmit: document.getElementById('td-submit'),
      'tab-labels': document.getElementById('tab-labels'),
      'tab-trace': document.getElementById('tab-trace'),
      'view-labels': document.getElementById('view-labels'),
      'view-trace': document.getElementById('view-trace'),
      labelsBody: document.getElementById('labels-body'),
      labelsError: document.getElementById('labels-error'),
      refreshLabels: document.getElementById('refresh-labels'),
      traceBody: document.getElementById('trace-body'),
      traceSummary: document.getElementById('trace-summary'),
      traceError: document.getElementById('trace-error'),
      refreshTrace: document.getElementById('refresh-trace'),
      traceApply: document.getElementById('trace-apply'),
      traceClear: document.getElementById('trace-clear'),
      traceExport: document.getElementById('trace-export')
    };
    wireEvents();

    if (!SUPABASE_URL || !ANON_KEY) {
      els.configWarning.classList.remove('hidden');
      els.loginSubmit.disabled = true;
      return;
    }
    if (storeGet(TOKEN_KEY)) {
      showApp();
      refreshAll();
    }
  });
})();
