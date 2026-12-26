(function () {
  'use strict';

  const INDEX_URL = './data/index.json';
  const RECIPES_DIR = './data/recipes';
  const PRICES_URL = './data/prices.json';
  const PRICE_OVERRIDES_STORAGE_KEY = 'cuisine_price_overrides_v1';
  const PANTRY_STORAGE_KEY = 'cuisine_pantry_v1';
  const SHOPPING_STORAGE_KEY = 'cuisine_shopping_v1';
  const PRESET_MULTIPLIERS = [0.5, 1, 1.5, 2, 3];
  const MIN_PORTIONS = 0.5;
  const MAX_PORTIONS = 999;

  /* ========================================================================
     Utilitaires génériques
     ======================================================================== */

  function normalizeText(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  /**
   * Formate un nombre avec au maximum 1 décimale, sans .0 inutile.
   */
  function formatQuantity(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return '';
    }
    const rounded = Math.round((value + Number.EPSILON) * 10) / 10;
    const clean = Object.is(rounded, -0) ? 0 : rounded;
    if (Number.isInteger(clean)) {
      return String(clean);
    }
    return clean.toFixed(1).replace(/\.0$/, '').replace('.', ',');
  }

  function parsePortionValue(raw) {
    const cleaned = String(raw || '').trim().replace(',', '.');
    if (!cleaned) {
      return null;
    }
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return null;
    }
    return Math.min(MAX_PORTIONS, Math.max(MIN_PORTIONS, parsed));
  }

  function formatCurrency(value, currency) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return '—';
    }
    const curr = currency || 'EUR';
    try {
      return new Intl.NumberFormat('fr-FR', {
        style: 'currency',
        currency: curr,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }).format(value);
    } catch (_err) {
      return value.toFixed(2).replace('.', ',') + ' ' + getCurrencySymbol(curr);
    }
  }

  function getCurrencySymbol(currency) {
    const code = String(currency || 'EUR').toUpperCase();
    if (code === 'EUR') return '€';
    if (code === 'USD') return '$';
    if (code === 'GBP') return '£';
    if (code === 'CHF') return 'CHF';
    return code;
  }

  function formatIsoDate(isoDate) {
    if (typeof isoDate !== 'string' || !isoDate.trim()) {
      return '';
    }
    const match = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) {
      return isoDate.trim();
    }
    return match[3] + '/' + match[2] + '/' + match[1];
  }

  /* ========================================================================
     Catalogue des prix, overrides localStorage et calcul de coût
     ======================================================================== */

  function normalizeUnit(unit) {
    const raw = normalizeText(unit);
    if (
      !raw ||
      raw === 'piece' ||
      raw === 'pieces' ||
      raw === 'unite' ||
      raw === 'unites' ||
      raw === 'u'
    ) {
      return { group: 'count', factor: 1 };
    }
    if (raw === 'mg') return { group: 'mass', factor: 0.001 };
    if (raw === 'g') return { group: 'mass', factor: 1 };
    if (raw === 'kg') return { group: 'mass', factor: 1000 };
    if (raw === 'ml') return { group: 'volume', factor: 1 };
    if (raw === 'cl') return { group: 'volume', factor: 10 };
    if (raw === 'dl') return { group: 'volume', factor: 100 };
    if (raw === 'l') return { group: 'volume', factor: 1000 };
    return { group: 'custom:' + raw, factor: 1 };
  }

  function readPriceOverrides() {
    try {
      const raw = window.localStorage.getItem(PRICE_OVERRIDES_STORAGE_KEY);
      if (!raw) {
        return {};
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      return parsed;
    } catch (_err) {
      return {};
    }
  }

  function writePriceOverrides(overrides) {
    try {
      const keys = Object.keys(overrides || {});
      if (keys.length === 0) {
        window.localStorage.removeItem(PRICE_OVERRIDES_STORAGE_KEY);
      } else {
        window.localStorage.setItem(PRICE_OVERRIDES_STORAGE_KEY, JSON.stringify(overrides));
      }
    } catch (_err) {
      // Ignore storage quota / private mode errors
    }
  }

  function clearPriceOverrides() {
    try {
      window.localStorage.removeItem(PRICE_OVERRIDES_STORAGE_KEY);
    } catch (_err) {
      // Ignore storage errors
    }
  }

  function mergePriceItems(baseItems, overrides) {
    const merged = {};
    const overriddenIds = new Set();

    Object.keys(baseItems || {}).forEach(function (id) {
      const base = baseItems[id];
      if (!base || typeof base !== 'object') {
        return;
      }
      const item = {
        name: typeof base.name === 'string' ? base.name : id,
        price: typeof base.price === 'number' && Number.isFinite(base.price) ? base.price : null,
        unit: typeof base.unit === 'string' ? base.unit : '',
        perQuantity: typeof base.perQuantity === 'number' && Number.isFinite(base.perQuantity) ? base.perQuantity : null
      };

      const ov = overrides && overrides[id];
      if (ov && typeof ov === 'object') {
        let changed = false;
        if (typeof ov.price === 'number' && Number.isFinite(ov.price) && ov.price >= 0) {
          if (Math.abs(ov.price - item.price) > 1e-6) {
            changed = true;
          }
          item.price = ov.price;
        }
        if (typeof ov.perQuantity === 'number' && Number.isFinite(ov.perQuantity) && ov.perQuantity > 0) {
          if (Math.abs(ov.perQuantity - item.perQuantity) > 1e-6) {
            changed = true;
          }
          item.perQuantity = ov.perQuantity;
        }
        if (changed) {
          overriddenIds.add(id);
        }
      }

      merged[id] = item;
    });

    return { items: merged, overriddenIds: overriddenIds };
  }

  async function loadPricesCatalog() {
    const data = await fetchJson(PRICES_URL);
    const currency = typeof data.currency === 'string' && data.currency.trim() ? data.currency.trim() : 'EUR';
    const updatedAt = typeof data.updatedAt === 'string' ? data.updatedAt.trim() : '';
    const baseItems = data && data.items && typeof data.items === 'object' ? data.items : {};
    const overrides = readPriceOverrides();
    const { items, overriddenIds } = mergePriceItems(baseItems, overrides);

    return {
      currency: currency,
      updatedAt: updatedAt,
      baseItems: baseItems,
      overrides: overrides,
      items: items,
      overriddenIds: overriddenIds
    };
  }

  function computeIngredientCost(ingredient, scaledQuantity, priceItems) {
    if (!ingredient || typeof ingredient.id !== 'string' || !ingredient.id.trim()) {
      return { status: 'missing' };
    }
    if (typeof scaledQuantity !== 'number' || !Number.isFinite(scaledQuantity) || scaledQuantity < 0) {
      return { status: 'missing' };
    }
    const item = priceItems ? priceItems[ingredient.id] : null;
    if (
      !item ||
      typeof item.price !== 'number' ||
      !Number.isFinite(item.price) ||
      item.price < 0 ||
      typeof item.perQuantity !== 'number' ||
      !Number.isFinite(item.perQuantity) ||
      item.perQuantity <= 0
    ) {
      return { status: 'missing' };
    }

    const ingUnit = normalizeUnit(ingredient.unit);
    const priceUnit = normalizeUnit(item.unit);
    if (ingUnit.group !== priceUnit.group) {
      return { status: 'missing', reason: 'unit_mismatch' };
    }

    const ratio = (scaledQuantity * ingUnit.factor) / (item.perQuantity * priceUnit.factor);
    return {
      status: 'ok',
      cost: ratio * item.price,
      item: item
    };
  }

  function computeRecipeCost(ingredients, factor, currentAmount, priceItems) {
    let totalCost = 0;
    let pricedCount = 0;
    let missingCount = 0;
    const details = [];

    (ingredients || []).forEach(function (ingredient) {
      const hasQty = typeof ingredient.quantity === 'number' && Number.isFinite(ingredient.quantity);
      const scaledQty = hasQty ? ingredient.quantity * factor : NaN;
      const result = computeIngredientCost(ingredient, scaledQty, priceItems);
      details.push(result);
      if (result.status === 'ok') {
        totalCost += result.cost;
        pricedCount += 1;
      } else {
        missingCount += 1;
      }
    });

    const costPerPortion = currentAmount > 0 && pricedCount > 0 ? totalCost / currentAmount : null;

    return {
      totalCost: pricedCount > 0 ? totalCost : null,
      costPerPortion: costPerPortion,
      pricedCount: pricedCount,
      missingCount: missingCount,
      details: details
    };
  }

  function formatNormalizedUnitPrice(item, currency) {
    if (
      !item ||
      typeof item.price !== 'number' ||
      !Number.isFinite(item.price) ||
      typeof item.perQuantity !== 'number' ||
      !Number.isFinite(item.perQuantity) ||
      item.perQuantity <= 0
    ) {
      return '—';
    }
    const unitInfo = normalizeUnit(item.unit);
    if (unitInfo.group === 'mass') {
      const perKg = (item.price / (item.perQuantity * unitInfo.factor)) * 1000;
      return formatCurrency(perKg, currency) + ' / kg';
    }
    if (unitInfo.group === 'volume') {
      const perLiter = (item.price / (item.perQuantity * unitInfo.factor)) * 1000;
      return formatCurrency(perLiter, currency) + ' / L';
    }
    const perOne = item.price / item.perQuantity;
    const unitLabel = item.unit ? item.unit : 'unité';
    return formatCurrency(perOne, currency) + ' / ' + unitLabel;
  }

  /* ========================================================================
     Mon placard (présence uniquement, localStorage)
     ======================================================================== */

  function readPantryIds() {
    try {
      const raw = window.localStorage.getItem(PANTRY_STORAGE_KEY);
      if (!raw) {
        return new Set();
      }
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed)
        ? parsed
        : (parsed && Array.isArray(parsed.availableIds) ? parsed.availableIds : []);
      const set = new Set();
      list.forEach(function (id) {
        if (typeof id === 'string' && id.trim()) {
          set.add(id.trim());
        }
      });
      return set;
    } catch (_err) {
      return new Set();
    }
  }

  function writePantryIds(idSet) {
    try {
      const arr = Array.from(idSet || []).filter(function (id) {
        return typeof id === 'string' && id.trim().length > 0;
      }).sort();
      if (arr.length === 0) {
        window.localStorage.removeItem(PANTRY_STORAGE_KEY);
      } else {
        window.localStorage.setItem(PANTRY_STORAGE_KEY, JSON.stringify(arr));
      }
    } catch (_err) {
      // Ignore storage quota / private mode errors
    }
  }

  function formatIngredientDisplayName(name, fallbackId) {
    const raw = typeof name === 'string' && name.trim() ? name.trim() : String(fallbackId || '');
    if (!raw) {
      return '';
    }
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  function evaluateRecipePantry(recipe, availableIds) {
    const seen = new Set();
    const uniqueIngredients = [];

    (recipe && Array.isArray(recipe.ingredients) ? recipe.ingredients : []).forEach(function (ing) {
      if (!ing || typeof ing.id !== 'string' || !ing.id.trim()) {
        return;
      }
      const id = ing.id.trim();
      if (seen.has(id)) {
        return;
      }
      seen.add(id);
      uniqueIngredients.push({
        id: id,
        name: formatIngredientDisplayName(ing.name, id)
      });
    });

    const missingIngredients = [];
    let presentCount = 0;

    uniqueIngredients.forEach(function (ing) {
      if (availableIds && availableIds.has(ing.id)) {
        presentCount += 1;
      } else {
        missingIngredients.push(ing);
      }
    });

    const totalCount = uniqueIngredients.length;
    const missingCount = missingIngredients.length;

    return {
      totalCount: totalCount,
      presentCount: presentCount,
      missingCount: missingCount,
      missingIngredients: missingIngredients,
      isReady: totalCount > 0 && missingCount === 0
    };
  }

  /* ========================================================================
     Liste de courses (localStorage : cuisine_shopping_v1)
     ======================================================================== */

  function makeShoppingUid() {
    return 'item_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function formatDateTimeFr(isoString) {
    if (!isoString) {
      return '';
    }
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    try {
      return new Intl.DateTimeFormat('fr-FR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }).format(date);
    } catch (_err) {
      return isoString;
    }
  }

  function sanitizeShoppingItem(raw) {
    if (!raw || typeof raw !== 'object') {
      return null;
    }
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '';
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : null;
    if (!name && !id) {
      return null;
    }
    const qty = typeof raw.quantity === 'number' && Number.isFinite(raw.quantity) && raw.quantity >= 0
      ? raw.quantity
      : null;
    const unit = typeof raw.unit === 'string' ? raw.unit.trim() : '';
    const sources = Array.isArray(raw.sources)
      ? raw.sources.filter(function (s) { return typeof s === 'string' && s.trim().length > 0; })
      : [];
    return {
      uid: typeof raw.uid === 'string' && raw.uid ? raw.uid : makeShoppingUid(),
      id: id,
      name: formatIngredientDisplayName(name, id),
      quantity: qty,
      unit: unit,
      sources: sources,
      fromRecipe: Boolean(raw.fromRecipe),
      checked: Boolean(raw.checked)
    };
  }

  function readShoppingState() {
    const empty = { draft: [], validated: null };
    try {
      const raw = window.localStorage.getItem(SHOPPING_STORAGE_KEY);
      if (!raw) {
        return empty;
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        return empty;
      }
      const draft = Array.isArray(parsed.draft)
        ? parsed.draft.map(sanitizeShoppingItem).filter(Boolean)
        : [];

      let validated = null;
      if (parsed.validated && typeof parsed.validated === 'object' && Array.isArray(parsed.validated.items)) {
        const items = parsed.validated.items.map(sanitizeShoppingItem).filter(Boolean);
        if (items.length > 0) {
          validated = {
            validatedAt: typeof parsed.validated.validatedAt === 'string' ? parsed.validated.validatedAt : null,
            items: items
          };
        }
      }
      return { draft: draft, validated: validated };
    } catch (_err) {
      return empty;
    }
  }

  function syncShoppingNavBadges(state) {
    const current = state || readShoppingState();
    const count = current.draft ? current.draft.length : 0;
    const badges = document.querySelectorAll('[data-shopping-count]');
    badges.forEach(function (badge) {
      badge.textContent = String(count);
      badge.hidden = count === 0;
    });
  }

  function writeShoppingState(state) {
    const payload = {
      draft: Array.isArray(state.draft) ? state.draft : [],
      validated: state.validated && Array.isArray(state.validated.items) && state.validated.items.length > 0
        ? state.validated
        : null
    };
    try {
      if (payload.draft.length === 0 && !payload.validated) {
        window.localStorage.removeItem(SHOPPING_STORAGE_KEY);
      } else {
        window.localStorage.setItem(SHOPPING_STORAGE_KEY, JSON.stringify(payload));
      }
    } catch (_err) {
      // Ignore storage quota / private mode errors
    }
    syncShoppingNavBadges(payload);
    return payload;
  }

  function addItemsToShoppingDraft(entries) {
    const state = readShoppingState();
    const validEntries = Array.isArray(entries) ? entries : [];

    validEntries.forEach(function (entry) {
      if (!entry) {
        return;
      }
      const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : null;
      const name = formatIngredientDisplayName(entry.name, id);
      if (!name) {
        return;
      }
      const qty = typeof entry.quantity === 'number' && Number.isFinite(entry.quantity) && entry.quantity >= 0
        ? Math.round((entry.quantity + Number.EPSILON) * 100) / 100
        : null;
      const unitStr = typeof entry.unit === 'string' ? entry.unit.trim() : '';
      const normUnit = normalizeText(unitStr);
      const source = typeof entry.source === 'string' && entry.source.trim() ? entry.source.trim() : '';
      const fromRecipe = Boolean(entry.fromRecipe);

      let match = null;

      if (id) {
        // 1. Même id et même unité
        match = state.draft.find(function (item) {
          return item.id === id && normalizeText(item.unit) === normUnit;
        });

        // 2. Si ajout depuis recette avec quantité, fusionne avec un article sans quantité/unité (ex. ajouté depuis Mon placard)
        if (!match && qty !== null) {
          match = state.draft.find(function (item) {
            return item.id === id && item.quantity === null && !item.unit;
          });
        }

        // 3. Si ajout sans quantité depuis Mon placard, rattache à l'article existant du même id sans écraser sa quantité
        if (!match && !fromRecipe && qty === null && !unitStr) {
          match = state.draft.find(function (item) {
            return item.id === id;
          });
        }
      }

      if (match) {
        if (qty !== null) {
          if (typeof match.quantity === 'number' && Number.isFinite(match.quantity)) {
            match.quantity = Math.round((match.quantity + qty + Number.EPSILON) * 100) / 100;
          } else {
            match.quantity = qty;
          }
          if (!match.unit && unitStr) {
            match.unit = unitStr;
          }
        }
        if (source && match.sources.indexOf(source) === -1) {
          match.sources.push(source);
        }
        if (fromRecipe) {
          match.fromRecipe = true;
        }
      } else {
        state.draft.push({
          uid: makeShoppingUid(),
          id: id,
          name: name,
          quantity: qty,
          unit: unitStr,
          sources: source ? [source] : [],
          fromRecipe: fromRecipe,
          checked: false
        });
      }
    });

    writeShoppingState(state);
    return {
      addedCount: validEntries.length,
      draftCount: state.draft.length
    };
  }

  function clearElement(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function createSvgIcon(paths, size) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    paths.forEach(function (def) {
      const node = document.createElementNS(svgNS, def.tag);
      Object.keys(def.attrs).forEach(function (attr) {
        node.setAttribute(attr, def.attrs[attr]);
      });
      svg.appendChild(node);
    });
    return svg;
  }

  async function fetchJson(url) {
    let response;
    try {
      response = await fetch(url, { cache: 'no-cache' });
    } catch (networkError) {
      const err = new Error('FETCH_FAILED');
      err.isFileProtocol = window.location.protocol === 'file:';
      err.url = url;
      err.cause = networkError;
      throw err;
    }

    if (!response.ok) {
      const err = new Error('HTTP_ERROR');
      err.status = response.status;
      err.url = url;
      throw err;
    }

    try {
      return await response.json();
    } catch (parseError) {
      const err = new Error('INVALID_JSON');
      err.url = url;
      err.cause = parseError;
      throw err;
    }
  }

  function showLoadingBanner(bannerEl, message) {
    clearElement(bannerEl);
    bannerEl.className = 'status-banner status-banner--loading';
    bannerEl.hidden = false;

    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');

    const text = document.createElement('span');
    text.textContent = message;

    bannerEl.appendChild(spinner);
    bannerEl.appendChild(text);
  }

  function hideBanner(bannerEl) {
    bannerEl.hidden = true;
    clearElement(bannerEl);
  }

  function showErrorBanner(bannerEl, options) {
    clearElement(bannerEl);
    bannerEl.className = 'status-banner status-banner--error';
    bannerEl.hidden = false;

    const heading = document.createElement('h2');
    heading.textContent = options.title;
    bannerEl.appendChild(heading);

    (options.paragraphs || []).forEach(function (text) {
      const p = document.createElement('p');
      p.textContent = text;
      bannerEl.appendChild(p);
    });

    if (options.isFileProtocol) {
      const list = document.createElement('ul');
      list.className = 'status-code-list';

      const tips = [
        { prefix: 'Avec VS Code : utilisez l’extension ', code: 'Live Server', suffix: ' (« Open with Live Server »).' },
        { prefix: 'Avec Node.js : lancez ', code: 'npx serve .', suffix: ' dans le dossier du projet.' },
        { prefix: 'Avec Python : lancez ', code: 'python -m http.server 8000', suffix: ' puis ouvrez http://localhost:8000.' }
      ];

      tips.forEach(function (tip) {
        const li = document.createElement('li');
        li.appendChild(document.createTextNode(tip.prefix));
        const codeEl = document.createElement('code');
        codeEl.textContent = tip.code;
        li.appendChild(codeEl);
        li.appendChild(document.createTextNode(tip.suffix));
        list.appendChild(li);
      });

      bannerEl.appendChild(list);

      const ghNote = document.createElement('p');
      ghNote.textContent = 'Sur GitHub Pages ou tout serveur HTTP local, le chargement des recettes fonctionne automatiquement.';
      bannerEl.appendChild(ghNote);
    }

    if (options.showBackLink) {
      const actions = document.createElement('div');
      actions.className = 'status-actions';

      const backBtn = document.createElement('a');
      backBtn.className = 'btn btn-primary';
      backBtn.href = './index.html';
      backBtn.textContent = 'Retour à la liste des recettes';

      actions.appendChild(backBtn);
      bannerEl.appendChild(actions);
    }
  }

  function buildFetchErrorOptions(error, context) {
    if (error && (error.isFileProtocol || window.location.protocol === 'file:')) {
      return {
        title: 'Ouverture directe (file://) bloquée par le navigateur',
        paragraphs: [
          'Les navigateurs interdisent les requêtes fetch() vers des fichiers JSON locaux lorsque la page est ouverte directement via file://.',
          'Lancez un petit serveur web local pour consulter le carnet de recettes :'
        ],
        isFileProtocol: true,
        showBackLink: context === 'recipe'
      };
    }

    if (error && error.status === 404 && context === 'recipe') {
      return {
        title: 'Recette introuvable',
        paragraphs: [
          'Aucune fiche recette ne correspond au paramètre demandé dans l’adresse.'
        ],
        showBackLink: true
      };
    }

    return {
      title: 'Impossible de charger les données',
      paragraphs: [
        context === 'recipe'
          ? 'Une erreur est survenue lors du chargement de cette fiche recette.'
          : context === 'prices'
            ? 'Une erreur est survenue lors du chargement du catalogue des prix (data/prices.json).'
            : context === 'pantry'
              ? 'Une erreur est survenue lors du chargement des recettes pour construire votre placard.'
              : 'Une erreur est survenue lors du chargement de la liste des recettes.',
        'Vérifiez que les fichiers JSON sont accessibles via un serveur local (Live Server ou npx serve) ou rechargez la page.'
      ],
      showBackLink: context === 'recipe' || context === 'prices' || context === 'pantry'
    };
  }

  /* ========================================================================
     Page d'accueil (index.html)
     ======================================================================== */

  async function initHomePage() {
    const searchInput = document.getElementById('recipe-search');
    const clearBtn = document.getElementById('search-clear');
    const countEl = document.getElementById('recipe-count');
    const listEl = document.getElementById('recipe-list');
    const statusBanner = document.getElementById('status-banner');
    const emptyState = document.getElementById('empty-search');
    const emptyQueryText = document.getElementById('empty-search-query');
    const emptyResetBtn = document.getElementById('empty-search-reset');
    const pantryFilterCheckbox = document.getElementById('pantry-ready-filter');
    const pantryFilterCountEl = document.getElementById('pantry-ready-filter-count');

    if (!listEl || !statusBanner) {
      return;
    }

    let allRecipes = [];
    const costPreviewBySlug = new Map();
    const pantryStatusBySlug = new Map();
    let priceCurrency = 'EUR';

    function updateCount(shownCount, totalCount, hasFilter) {
      if (!countEl) {
        return;
      }
      if (!hasFilter) {
        countEl.textContent = totalCount <= 1
          ? totalCount + ' recette disponible'
          : totalCount + ' recettes disponibles';
      } else {
        const label = shownCount <= 1 ? 'recette trouvée' : 'recettes trouvées';
        countEl.textContent = shownCount + ' ' + label + ' sur ' + totalCount;
      }
    }

    function renderRecipeList(query) {
      const rawQuery = String(query || '').trim();
      const normQuery = normalizeText(rawQuery);
      const onlyPantryReady = Boolean(pantryFilterCheckbox && pantryFilterCheckbox.checked);

      const filtered = allRecipes.filter(function (recipe) {
        if (normQuery && !normalizeText(recipe.title).includes(normQuery)) {
          return false;
        }
        if (onlyPantryReady) {
          const pantryStatus = pantryStatusBySlug.get(recipe.slug);
          return Boolean(pantryStatus && pantryStatus.isReady);
        }
        return true;
      });

      clearElement(listEl);

      if (clearBtn) {
        clearBtn.hidden = rawQuery.length === 0;
      }

      updateCount(filtered.length, allRecipes.length, normQuery.length > 0 || onlyPantryReady);

      if (filtered.length === 0 && allRecipes.length > 0) {
        if (emptyState) {
          emptyState.hidden = false;
        }
        if (emptyQueryText) {
          if (onlyPantryReady && normQuery) {
            emptyQueryText.textContent = 'Aucune recette réalisable avec votre placard ne correspond à « ' + rawQuery + ' ».';
          } else if (onlyPantryReady) {
            emptyQueryText.textContent = 'Aucune recette n’est complète avec votre placard actuel. Mettez à jour vos ingrédients dans Mon placard.';
          } else {
            emptyQueryText.textContent = 'Filtre actif : « ' + rawQuery + ' »';
          }
        }
        return;
      }

      if (emptyState) {
        emptyState.hidden = true;
      }

      const fragment = document.createDocumentFragment();
      filtered.forEach(function (recipe) {
        const card = document.createElement('a');
        card.className = 'recipe-card';
        card.href = './recette.html?slug=' + encodeURIComponent(recipe.slug);

        const body = document.createElement('div');
        body.className = 'recipe-card-body';

        const title = document.createElement('h2');
        title.className = 'recipe-card-title';
        title.textContent = recipe.title;

        const preview = costPreviewBySlug.get(recipe.slug);
        const pantryStatus = pantryStatusBySlug.get(recipe.slug);
        body.appendChild(title);

        if (preview || (pantryStatus && pantryStatus.isReady)) {
          const metaRow = document.createElement('div');
          metaRow.className = 'recipe-card-meta';

          if (pantryStatus && pantryStatus.isReady) {
            const readyPill = document.createElement('span');
            readyPill.className = 'recipe-card-ready';
            readyPill.textContent = 'Réalisable';
            metaRow.appendChild(readyPill);
          }

          if (preview && preview.totalCost !== null) {
            const costPill = document.createElement('span');
            costPill.className = 'recipe-card-cost';
            let text = formatCurrency(preview.totalCost, priceCurrency);
            if (preview.costPerPortion !== null) {
              text += ' · ' + formatCurrency(preview.costPerPortion, priceCurrency) + ' / portion';
            }
            costPill.textContent = text;
            metaRow.appendChild(costPill);
          }

          if (preview && preview.missingCount > 0) {
            const missingPill = document.createElement('span');
            missingPill.className = 'recipe-card-missing';
            missingPill.textContent = 'Prix manquant';
            metaRow.appendChild(missingPill);
          }

          if (metaRow.childNodes.length > 0) {
            body.appendChild(metaRow);
          }
        }

        const cta = document.createElement('span');
        cta.className = 'recipe-card-cta';
        cta.textContent = 'Ouvrir la fiche';

        body.appendChild(cta);

        const arrow = document.createElement('span');
        arrow.className = 'recipe-card-arrow';
        arrow.appendChild(
          createSvgIcon([{ tag: 'polyline', attrs: { points: '9 18 15 12 9 6' } }], 20)
        );

        card.appendChild(body);
        card.appendChild(arrow);
        fragment.appendChild(card);
      });

      listEl.appendChild(fragment);
    }

    function resetSearch() {
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      if (pantryFilterCheckbox) {
        pantryFilterCheckbox.checked = false;
      }
      renderRecipeList('');
    }

    if (pantryFilterCheckbox) {
      pantryFilterCheckbox.addEventListener('change', function () {
        renderRecipeList(searchInput ? searchInput.value : '');
      });
    }

    if (searchInput) {
      searchInput.addEventListener('input', function () {
        renderRecipeList(searchInput.value);
      });

      searchInput.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && searchInput.value) {
          event.preventDefault();
          resetSearch();
        }
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', resetSearch);
    }

    if (emptyResetBtn) {
      emptyResetBtn.addEventListener('click', resetSearch);
    }

    showLoadingBanner(statusBanner, 'Chargement des recettes…');

    try {
      const data = await fetchJson(INDEX_URL);
      const recipes = Array.isArray(data) ? data : (Array.isArray(data.recipes) ? data.recipes : []);
      allRecipes = recipes.filter(function (item) {
        return item && typeof item.slug === 'string' && typeof item.title === 'string';
      });

      hideBanner(statusBanner);

      if (allRecipes.length === 0) {
        showErrorBanner(statusBanner, {
          title: 'Aucune recette enregistrée',
          paragraphs: ['Le fichier data/index.json ne contient aucune recette pour le moment.']
        });
        return;
      }

      renderRecipeList(searchInput ? searchInput.value : '');

      // Chargement non bloquant des détails recettes (placard + aperçu des coûts)
      const [catalogRes, recipeResults] = await Promise.all([
        loadPricesCatalog().then(
          function (value) { return { ok: true, value: value }; },
          function () { return { ok: false, value: null }; }
        ),
        Promise.allSettled(
          allRecipes.map(function (item) {
            return fetchJson(RECIPES_DIR + '/' + encodeURIComponent(item.slug) + '.json');
          })
        )
      ]);

      const catalog = catalogRes.ok ? catalogRes.value : null;
      if (catalog) {
        priceCurrency = catalog.currency;
      }

      const availablePantryIds = readPantryIds();
      let readyCount = 0;

      recipeResults.forEach(function (res, index) {
        if (res.status !== 'fulfilled' || !res.value) {
          return;
        }
        const slug = allRecipes[index].slug;
        const recipeData = res.value;

        const pantryStatus = evaluateRecipePantry(recipeData, availablePantryIds);
        pantryStatusBySlug.set(slug, pantryStatus);
        if (pantryStatus.isReady) {
          readyCount += 1;
        }

        if (catalog) {
          const baseAmt = recipeData.yield && typeof recipeData.yield.amount === 'number' && recipeData.yield.amount > 0
            ? recipeData.yield.amount
            : 1;
          const summary = computeRecipeCost(recipeData.ingredients || [], 1, baseAmt, catalog.items);
          costPreviewBySlug.set(slug, summary);
        }
      });

      if (pantryFilterCountEl) {
        pantryFilterCountEl.hidden = false;
        pantryFilterCountEl.textContent = String(readyCount);
      }

      renderRecipeList(searchInput ? searchInput.value : '');
    } catch (error) {
      showErrorBanner(statusBanner, buildFetchErrorOptions(error, 'home'));
    }
  }

  /* ========================================================================
     Construction de la grille Cooking For Engineers
     ======================================================================== */

  /**
   * Calcule la matrice (ingrédients × étapes) en gérant :
   * - l'entrée de chaque ingrédient via firstStepId
   * - la fusion verticale (rowspan) des ingrédients combinés dans une étape
   * - la transmission depuis les étapes précédentes (receivesFromPrevious)
   * - les connecteurs d'attente (leadin) avant l'entrée d'un ingrédient
   */
  function buildCfeGrid(ingredients, steps) {
    const rowCount = ingredients.length;
    const colCount = steps.length;
    const stepIndexById = new Map();

    steps.forEach(function (step, index) {
      stepIndexById.set(step.id, index);
    });

    const enteredAt = ingredients.map(function (ing) {
      return stepIndexById.has(ing.firstStepId) ? stepIndexById.get(ing.firstStepId) : -1;
    });

    const grid = Array.from({ length: rowCount }, function () {
      return new Array(colCount).fill(null);
    });

    const allEnteredRows = new Set();

    for (let c = 0; c < colCount; c += 1) {
      const step = steps[c];
      const directRows = [];

      for (let r = 0; r < rowCount; r += 1) {
        if (enteredAt[r] === c) {
          directRows.push(r);
          allEnteredRows.add(r);
        }
      }

      const receivesPrevious = c > 0 && step.receivesFromPrevious !== false;
      const activeRows = receivesPrevious
        ? Array.from(allEnteredRows).sort(function (a, b) { return a - b; })
        : directRows.slice();

      // Découpe activeRows en blocs contigus pour des rowspan valides
      const runs = [];
      for (let i = 0; i < activeRows.length; i += 1) {
        const r = activeRows[i];
        if (runs.length === 0 || r !== runs[runs.length - 1].end + 1) {
          runs.push({ start: r, end: r });
        } else {
          runs[runs.length - 1].end = r;
        }
      }

      runs.forEach(function (run) {
        const directInRun = directRows.filter(function (r) {
          return r >= run.start && r <= run.end;
        });

        grid[run.start][c] = {
          type: 'step',
          step: step,
          stepIndex: c,
          startRow: run.start,
          endRow: run.end,
          rowspan: run.end - run.start + 1,
          directRows: directInRun,
          receivesPrevious: receivesPrevious
        };

        for (let r = run.start + 1; r <= run.end; r += 1) {
          grid[r][c] = { type: 'spanned' };
        }
      });

      for (let r = 0; r < rowCount; r += 1) {
        if (grid[r][c] !== null) {
          continue;
        }
        if (enteredAt[r] > c) {
          grid[r][c] = { type: 'leadin', targetStepIndex: enteredAt[r] };
        } else if (enteredAt[r] >= 0 && enteredAt[r] < c) {
          grid[r][c] = { type: 'carryover' };
        } else {
          grid[r][c] = { type: 'empty' };
        }
      }
    }

    return { grid: grid, enteredAt: enteredAt };
  }

  /* ========================================================================
     Page détail recette (recette.html)
     ======================================================================== */

  async function initRecipePage() {
    const statusBanner = document.getElementById('status-banner');
    const articleEl = document.getElementById('recipe-content');
    const titleEl = document.getElementById('recipe-title');
    const baseYieldEl = document.getElementById('recipe-base-yield');
    const scaleBadgeEl = document.getElementById('yield-scale-badge');
    const resetYieldBtn = document.getElementById('yield-reset');
    const decreaseBtn = document.getElementById('yield-decrease');
    const increaseBtn = document.getElementById('yield-increase');
    const yieldInput = document.getElementById('yield-input');
    const yieldUnitEl = document.getElementById('yield-unit');
    const presetsContainer = document.getElementById('yield-presets');
    const tableScrollEl = document.getElementById('cfe-scroll');
    const tableEl = document.getElementById('cfe-table');
    const scrollControlsEl = document.getElementById('scroll-controls');
    const scrollLeftBtn = document.getElementById('scroll-left-btn');
    const scrollRightBtn = document.getElementById('scroll-right-btn');
    const clearChecksBtn = document.getElementById('clear-checks-btn');
    const commentSection = document.getElementById('general-comment-section');
    const commentTextEl = document.getElementById('general-comment-text');
    const costPanelEl = document.getElementById('cost-panel');
    const costLocalBadgeEl = document.getElementById('cost-local-badge');
    const costMissingBadgeEl = document.getElementById('cost-missing-badge');
    const costTotalValueEl = document.getElementById('cost-total-value');
    const costTotalSubEl = document.getElementById('cost-total-sub');
    const costPerPortionValueEl = document.getElementById('cost-per-portion-value');
    const costPerPortionSubEl = document.getElementById('cost-per-portion-sub');
    const addToShoppingBtn = document.getElementById('add-to-shopping-btn');
    const recipeShoppingToast = document.getElementById('recipe-shopping-toast');

    if (!statusBanner || !articleEl || !tableEl) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const slug = (params.get('slug') || '').trim();

    if (!slug || !/^[a-z0-9-]+$/i.test(slug)) {
      showErrorBanner(statusBanner, {
        title: 'Recette non spécifiée',
        paragraphs: [
          'L’adresse ne contient pas d’identifiant de recette valide (?slug=...). Choisissez une recette depuis la liste.'
        ],
        showBackLink: true
      });
      return;
    }

    showLoadingBanner(statusBanner, 'Chargement de la recette…');

    let recipe;
    let pricesCatalog = null;
    try {
      const [recipeRes, pricesRes] = await Promise.allSettled([
        fetchJson(RECIPES_DIR + '/' + encodeURIComponent(slug) + '.json'),
        loadPricesCatalog()
      ]);

      if (recipeRes.status !== 'fulfilled') {
        throw recipeRes.reason;
      }
      recipe = recipeRes.value;

      if (pricesRes.status === 'fulfilled') {
        pricesCatalog = pricesRes.value;
      }
    } catch (error) {
      showErrorBanner(statusBanner, buildFetchErrorOptions(error, 'recipe'));
      return;
    }

    hideBanner(statusBanner);
    articleEl.hidden = false;

    const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
    const steps = Array.isArray(recipe.steps) ? recipe.steps : [];

    const rawBaseAmount = recipe.yield && typeof recipe.yield.amount === 'number' && recipe.yield.amount > 0
      ? recipe.yield.amount
      : 1;
    const baseAmount = rawBaseAmount;
    const yieldUnit = recipe.yield && typeof recipe.yield.unit === 'string' && recipe.yield.unit.trim()
      ? recipe.yield.unit.trim()
      : 'portions';
    const baseLabel = recipe.yield && typeof recipe.yield.label === 'string' && recipe.yield.label.trim()
      ? recipe.yield.label.trim()
      : formatQuantity(baseAmount) + ' ' + yieldUnit;

    document.title = recipe.title + ' — Carnet de recettes';
    titleEl.textContent = recipe.title;
    baseYieldEl.textContent = 'Recette de base : ' + baseLabel;
    yieldUnitEl.textContent = yieldUnit;

    /* --- Rendu du tableau Cooking For Engineers --- */
    const { grid, enteredAt } = buildCfeGrid(ingredients, steps);
    const availablePantryIds = readPantryIds();
    const quantityBindings = [];
    const costBindings = [];
    let activeStepIndex = null;

    function updateClearChecksVisibility() {
      if (!clearChecksBtn) {
        return;
      }
      const checkedCount = tableEl.querySelectorAll('.cfe-ingredient-row.is-checked').length;
      clearChecksBtn.hidden = checkedCount === 0;
    }

    function setActiveStep(stepIdx) {
      activeStepIndex = activeStepIndex === stepIdx ? null : stepIdx;

      const stepHeaders = tableEl.querySelectorAll('.cfe-step-th');
      stepHeaders.forEach(function (th) {
        const isMatch = Number(th.dataset.stepIndex) === activeStepIndex;
        th.classList.toggle('is-step-active', isMatch);
        th.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
      });

      const stepCells = tableEl.querySelectorAll('.cfe-step-cell');
      stepCells.forEach(function (td) {
        const isMatch = Number(td.dataset.stepIndex) === activeStepIndex;
        td.classList.toggle('is-step-active', isMatch);
        td.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
      });

      const leadins = tableEl.querySelectorAll('.cfe-leadin');
      leadins.forEach(function (td) {
        const isMatch = Number(td.dataset.targetStep) === activeStepIndex;
        td.classList.toggle('is-step-active', isMatch);
      });

      const rows = tableEl.querySelectorAll('.cfe-ingredient-row');
      rows.forEach(function (tr) {
        const isEntry = Number(tr.dataset.firstStep) === activeStepIndex;
        tr.classList.toggle('is-row-highlighted', isEntry);
      });
    }

    function renderTable() {
      clearElement(tableEl);
      quantityBindings.length = 0;
      costBindings.length = 0;

      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');

      const ingHeader = document.createElement('th');
      ingHeader.scope = 'col';
      ingHeader.className = 'cfe-sticky-col';
      ingHeader.textContent = 'Ingrédients';
      headRow.appendChild(ingHeader);

      steps.forEach(function (step, index) {
        const th = document.createElement('th');
        th.scope = 'col';
        th.className = 'cfe-step-th';
        th.dataset.stepIndex = String(index);
        th.tabIndex = 0;
        th.setAttribute('role', 'button');
        th.setAttribute('aria-pressed', 'false');
        th.setAttribute('aria-label', 'Étape ' + (index + 1) + ' : ' + step.title);

        const wrap = document.createElement('div');
        wrap.className = 'cfe-step-header';

        const num = document.createElement('span');
        num.className = 'cfe-step-num';
        num.textContent = String(index + 1);

        const heading = document.createElement('span');
        heading.className = 'cfe-step-heading';
        heading.textContent = step.title;

        wrap.appendChild(num);
        wrap.appendChild(heading);
        th.appendChild(wrap);

        const toggle = function () { setActiveStep(index); };
        th.addEventListener('click', toggle);
        th.addEventListener('keydown', function (event) {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggle();
          }
        });

        headRow.appendChild(th);
      });

      thead.appendChild(headRow);
      tableEl.appendChild(thead);

      const tbody = document.createElement('tbody');

      ingredients.forEach(function (ingredient, r) {
        const tr = document.createElement('tr');
        tr.className = 'cfe-ingredient-row';
        tr.dataset.rowIndex = String(r);
        tr.dataset.firstStep = String(enteredAt[r]);

        // Cellule ingrédient figée à gauche
        const th = document.createElement('th');
        th.scope = 'row';
        th.className = 'cfe-sticky-col cfe-ingredient-cell';
        th.tabIndex = 0;
        th.setAttribute('role', 'button');
        th.setAttribute('aria-pressed', 'false');

        const inner = document.createElement('div');
        inner.className = 'cfe-ingredient-inner';

        const topRow = document.createElement('div');
        topRow.className = 'cfe-ingredient-top';

        const hasNumericQty = typeof ingredient.quantity === 'number' && Number.isFinite(ingredient.quantity);
        const hasUnit = typeof ingredient.unit === 'string' && ingredient.unit.trim().length > 0;

        if (hasNumericQty) {
          const qtyGroup = document.createElement('span');
          qtyGroup.className = 'cfe-qty-group';

          const qtyValueSpan = document.createElement('span');
          qtyValueSpan.className = 'cfe-qty';
          qtyValueSpan.textContent = formatQuantity(ingredient.quantity);
          qtyGroup.appendChild(qtyValueSpan);

          if (hasUnit) {
            const unitSpan = document.createElement('span');
            unitSpan.className = 'cfe-unit';
            unitSpan.textContent = ingredient.unit.trim();
            qtyGroup.appendChild(unitSpan);
          }

          quantityBindings.push({
            baseQuantity: ingredient.quantity,
            valueEl: qtyValueSpan,
            groupEl: qtyGroup
          });

          topRow.appendChild(qtyGroup);
        } else {
          const spacer = document.createElement('span');
          topRow.appendChild(spacer);
        }

        const checkBadge = document.createElement('span');
        checkBadge.className = 'cfe-check-indicator';
        checkBadge.setAttribute('aria-hidden', 'true');
        checkBadge.appendChild(
          createSvgIcon([{ tag: 'polyline', attrs: { points: '20 6 9 17 4 12' } }], 13)
        );
        topRow.appendChild(checkBadge);

        const nameEl = document.createElement('span');
        nameEl.className = 'cfe-ingredient-name';
        nameEl.textContent = ingredient.name;

        inner.appendChild(topRow);
        inner.appendChild(nameEl);

        if (typeof ingredient.note === 'string' && ingredient.note.trim().length > 0) {
          const noteEl = document.createElement('span');
          noteEl.className = 'cfe-ingredient-note';
          noteEl.textContent = ingredient.note.trim();
          inner.appendChild(noteEl);
        }

        const metaRow = document.createElement('div');
        metaRow.className = 'cfe-ingredient-meta';

        const costEl = document.createElement('span');
        costEl.className = 'cfe-ingredient-cost';
        metaRow.appendChild(costEl);
        costBindings.push({
          ingredient: ingredient,
          el: costEl
        });

        if (typeof ingredient.id === 'string' && ingredient.id.trim() && !availablePantryIds.has(ingredient.id.trim())) {
          const pantryBadge = document.createElement('span');
          pantryBadge.className = 'cfe-pantry-missing';
          pantryBadge.textContent = 'Absent du placard';
          pantryBadge.title = 'Ingrédient non coché dans Mon placard';
          metaRow.appendChild(pantryBadge);
        }

        inner.appendChild(metaRow);

        th.appendChild(inner);

        const toggleCheck = function () {
          const isChecked = tr.classList.toggle('is-checked');
          th.setAttribute('aria-pressed', isChecked ? 'true' : 'false');
          updateClearChecksVisibility();
        };

        th.addEventListener('click', toggleCheck);
        th.addEventListener('keydown', function (event) {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggleCheck();
          }
        });

        tr.appendChild(th);

        // Cellules d'étapes et connecteurs à droite
        for (let c = 0; c < steps.length; c += 1) {
          const cell = grid[r][c];
          if (!cell || cell.type === 'spanned') {
            continue;
          }

          if (cell.type === 'leadin') {
            let span = 1;
            while (
              c + span < steps.length &&
              grid[r][c + span] &&
              grid[r][c + span].type === 'leadin' &&
              grid[r][c + span].targetStepIndex === cell.targetStepIndex
            ) {
              span += 1;
            }

            const td = document.createElement('td');
            td.className = 'cfe-leadin';
            td.dataset.targetStep = String(cell.targetStepIndex);
            if (span > 1) {
              td.colSpan = span;
            }
            const targetStep = steps[cell.targetStepIndex];
            if (targetStep) {
              td.title = ingredient.name + ' entre à l’étape ' + (cell.targetStepIndex + 1) + ' (' + targetStep.title + ')';
            }

            const track = document.createElement('div');
            track.className = 'cfe-leadin-track';
            track.setAttribute('aria-hidden', 'true');

            const dot = document.createElement('span');
            dot.className = 'cfe-leadin-dot';
            const line = document.createElement('span');
            line.className = 'cfe-leadin-line';
            const arrow = document.createElement('span');
            arrow.className = 'cfe-leadin-arrow';

            track.appendChild(dot);
            track.appendChild(line);
            track.appendChild(arrow);
            td.appendChild(track);
            tr.appendChild(td);

            c += span - 1;
            continue;
          }

          if (cell.type === 'carryover') {
            let span = 1;
            while (
              c + span < steps.length &&
              grid[r][c + span] &&
              grid[r][c + span].type === 'carryover'
            ) {
              span += 1;
            }

            const td = document.createElement('td');
            td.className = 'cfe-carryover';
            if (span > 1) {
              td.colSpan = span;
            }

            const track = document.createElement('div');
            track.className = 'cfe-leadin-track';
            track.setAttribute('aria-hidden', 'true');

            const line = document.createElement('span');
            line.className = 'cfe-carryover-line';
            const arrow = document.createElement('span');
            arrow.className = 'cfe-carryover-arrow';

            track.appendChild(line);
            track.appendChild(arrow);
            td.appendChild(track);
            tr.appendChild(td);

            c += span - 1;
            continue;
          }

          if (cell.type === 'step') {
            const td = document.createElement('td');
            const classes = ['cfe-step-cell'];
            if (c % 2 === 1) {
              classes.push('is-col-odd');
            }
            if (cell.endRow === ingredients.length - 1) {
              classes.push('is-bottom-edge');
            }
            if (c === steps.length - 1) {
              classes.push('is-right-edge');
            }
            td.className = classes.join(' ');
            td.dataset.stepIndex = String(c);
            td.tabIndex = 0;
            td.setAttribute('role', 'button');
            td.setAttribute('aria-pressed', 'false');

            if (cell.rowspan > 1) {
              td.rowSpan = cell.rowspan;
            }

            const body = document.createElement('div');
            body.className = 'cfe-step-body';

            if (cell.receivesPrevious) {
              const flowTag = document.createElement('span');
              flowTag.className = 'cfe-step-flow-tag';
              flowTag.textContent = cell.directRows.length > 0 ? '→ Suite + ajout' : '→ Suite';
              body.appendChild(flowTag);
            } else if (c === 0 || cell.step.receivesFromPrevious === false) {
              const flowTag = document.createElement('span');
              flowTag.className = 'cfe-step-flow-tag';
              flowTag.textContent = 'Départ';
              body.appendChild(flowTag);
            }

            const instructionEl = document.createElement('p');
            instructionEl.className = 'cfe-step-instruction';
            instructionEl.textContent = cell.step.instruction;
            body.appendChild(instructionEl);

            if (cell.directRows.length > 0 && c > 0) {
              const addedNames = cell.directRows.map(function (idx) {
                return ingredients[idx].name;
              });
              const additionsEl = document.createElement('p');
              additionsEl.className = 'cfe-step-additions';
              additionsEl.textContent = '+ ' + addedNames.join(', ');
              body.appendChild(additionsEl);
            }

            td.appendChild(body);

            const stepIndex = c;
            const toggleStep = function () { setActiveStep(stepIndex); };
            td.addEventListener('click', toggleStep);
            td.addEventListener('keydown', function (event) {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                toggleStep();
              }
            });

            tr.appendChild(td);
            continue;
          }

          const emptyTd = document.createElement('td');
          emptyTd.className = 'cfe-empty';
          tr.appendChild(emptyTd);
        }

        tbody.appendChild(tr);
      });

      tableEl.appendChild(tbody);
    }

    renderTable();

    if (clearChecksBtn) {
      clearChecksBtn.addEventListener('click', function () {
        tableEl.querySelectorAll('.cfe-ingredient-row.is-checked').forEach(function (tr) {
          tr.classList.remove('is-checked');
          const cell = tr.querySelector('.cfe-ingredient-cell');
          if (cell) {
            cell.setAttribute('aria-pressed', 'false');
          }
        });
        updateClearChecksVisibility();
      });
    }

    /* --- Ajusteur de portions --- */
    let currentAmount = baseAmount;
    const presetButtons = [];

    PRESET_MULTIPLIERS.forEach(function (multiplier) {
      const targetAmount = Math.round((baseAmount * multiplier + Number.EPSILON) * 10) / 10;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-btn';
      btn.dataset.multiplier = String(multiplier);
      btn.dataset.targetAmount = String(targetAmount);
      btn.setAttribute('aria-pressed', multiplier === 1 ? 'true' : 'false');

      const mainLabel = document.createElement('span');
      mainLabel.textContent = multiplier === 1 ? 'Base (×1)' : '×' + formatQuantity(multiplier);

      const subLabel = document.createElement('span');
      subLabel.className = 'preset-sub';
      subLabel.textContent = '(' + formatQuantity(targetAmount) + ')';

      btn.appendChild(mainLabel);
      btn.appendChild(subLabel);

      btn.addEventListener('click', function () {
        applyPortions(targetAmount, true);
      });

      presetButtons.push(btn);
      presetsContainer.appendChild(btn);
    });

    function applyPortions(nextAmount, syncInputText) {
      const clamped = Math.min(MAX_PORTIONS, Math.max(MIN_PORTIONS, nextAmount));
      currentAmount = Math.round((clamped + Number.EPSILON) * 10) / 10;

      const factor = currentAmount / baseAmount;
      const isScaled = Math.abs(currentAmount - baseAmount) > 0.001;

      if (syncInputText) {
        yieldInput.value = formatQuantity(currentAmount);
      }

      decreaseBtn.disabled = currentAmount <= MIN_PORTIONS;
      increaseBtn.disabled = currentAmount >= MAX_PORTIONS;

      scaleBadgeEl.hidden = !isScaled;
      resetYieldBtn.hidden = !isScaled;
      if (isScaled) {
        scaleBadgeEl.textContent = '×' + formatQuantity(factor);
      }

      presetButtons.forEach(function (btn) {
        const presetTarget = Number(btn.dataset.targetAmount);
        const isActive = Math.abs(presetTarget - currentAmount) < 0.01;
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      });

      quantityBindings.forEach(function (binding) {
        const scaledQty = binding.baseQuantity * factor;
        binding.valueEl.textContent = formatQuantity(scaledQty);
        binding.groupEl.classList.toggle('is-scaled', isScaled);
      });

      updateCostUI(factor);
    }

    function updateCostUI(factor) {
      const priceItems = pricesCatalog ? pricesCatalog.items : {};
      const currency = pricesCatalog ? pricesCatalog.currency : 'EUR';
      const costSummary = computeRecipeCost(ingredients, factor, currentAmount, priceItems);

      costBindings.forEach(function (binding, idx) {
        const detail = costSummary.details[idx];
        if (detail && detail.status === 'ok') {
          binding.el.className = 'cfe-ingredient-cost';
          binding.el.textContent = formatCurrency(detail.cost, currency);
        } else {
          binding.el.className = 'cfe-ingredient-cost is-missing';
          binding.el.textContent = 'Prix manquant';
        }
      });

      if (!costPanelEl) {
        return;
      }

      costPanelEl.hidden = false;

      if (costLocalBadgeEl) {
        costLocalBadgeEl.hidden = !(pricesCatalog && pricesCatalog.overriddenIds.size > 0);
      }

      if (costMissingBadgeEl) {
        if (costSummary.missingCount > 0) {
          costMissingBadgeEl.hidden = false;
          costMissingBadgeEl.textContent = costSummary.missingCount === 1
            ? '1 prix manquant'
            : costSummary.missingCount + ' prix manquants';
        } else {
          costMissingBadgeEl.hidden = true;
        }
      }

      if (costTotalValueEl) {
        costTotalValueEl.textContent = costSummary.totalCost !== null
          ? formatCurrency(costSummary.totalCost, currency)
          : 'Prix manquant';
      }

      if (costTotalSubEl) {
        let sub = 'pour ' + formatQuantity(currentAmount) + ' ' + yieldUnit;
        if (costSummary.missingCount > 0 && costSummary.pricedCount > 0) {
          sub += ' (hors ingrédients sans prix)';
        }
        costTotalSubEl.textContent = sub;
      }

      if (costPerPortionValueEl) {
        costPerPortionValueEl.textContent = costSummary.costPerPortion !== null
          ? formatCurrency(costSummary.costPerPortion, currency)
          : '—';
      }

      if (costPerPortionSubEl) {
        costPerPortionSubEl.textContent = 'par portion (' + yieldUnit + ')';
      }
    }

    function stepDown() {
      if (currentAmount <= MIN_PORTIONS) {
        return;
      }
      let next;
      if (currentAmount > 1) {
        next = Number.isInteger(currentAmount) ? currentAmount - 1 : Math.floor(currentAmount);
      } else {
        next = MIN_PORTIONS;
      }
      applyPortions(next, true);
    }

    function stepUp() {
      if (currentAmount >= MAX_PORTIONS) {
        return;
      }
      let next;
      if (currentAmount < 1) {
        next = 1;
      } else {
        next = Number.isInteger(currentAmount) ? currentAmount + 1 : Math.ceil(currentAmount);
      }
      applyPortions(next, true);
    }

    decreaseBtn.addEventListener('click', stepDown);
    increaseBtn.addEventListener('click', stepUp);

    resetYieldBtn.addEventListener('click', function () {
      applyPortions(baseAmount, true);

    /* --- Ajout des ingrédients ajustés à la liste de courses --- */
    let toastTimerId = null;
    if (addToShoppingBtn) {
      addToShoppingBtn.addEventListener('click', function () {
        const factor = currentAmount / baseAmount;
        const entries = ingredients.map(function (ing) {
          const hasQty = typeof ing.quantity === 'number' && Number.isFinite(ing.quantity);
          const scaled = hasQty
            ? Math.round((ing.quantity * factor + Number.EPSILON) * 10) / 10
            : null;
          return {
            id: ing.id || null,
            name: ing.name,
            quantity: scaled,
            unit: typeof ing.unit === 'string' ? ing.unit.trim() : '',
            source: recipe.title,
            fromRecipe: true
          };
        });

        const result = addItemsToShoppingDraft(entries);

        if (recipeShoppingToast) {
          clearElement(recipeShoppingToast);
          const msg = document.createElement('span');
          msg.textContent = result.addedCount + ' ingrédients ajoutés pour ' + formatQuantity(currentAmount) + ' ' + yieldUnit + '.';
          const link = document.createElement('a');
          link.className = 'toast-link';
          link.href = './courses.html';
          link.textContent = 'Voir la liste de courses →';
          recipeShoppingToast.appendChild(msg);
          recipeShoppingToast.appendChild(link);
          recipeShoppingToast.hidden = false;

          if (toastTimerId) {
            window.clearTimeout(toastTimerId);
          }
          toastTimerId = window.setTimeout(function () {
            recipeShoppingToast.hidden = true;
          }, 7000);
        }
      });
    }
    });

    yieldInput.addEventListener('input', function () {
      const parsed = parsePortionValue(yieldInput.value);
      if (parsed !== null) {
        applyPortions(parsed, false);
      }
    });

    yieldInput.addEventListener('blur', function () {
      const parsed = parsePortionValue(yieldInput.value);
      applyPortions(parsed !== null ? parsed : currentAmount, true);
    });

    yieldInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        yieldInput.blur();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        stepUp();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        stepDown();
      }
    });

    applyPortions(baseAmount, true);

    /* --- Ajout des ingrédients ajustés à la liste de courses --- */
    let toastTimerId = null;
    if (addToShoppingBtn) {
      addToShoppingBtn.addEventListener('click', function () {
        const factor = currentAmount / baseAmount;
        const entries = ingredients.map(function (ing) {
          const hasQty = typeof ing.quantity === 'number' && Number.isFinite(ing.quantity);
          const scaled = hasQty
            ? Math.round((ing.quantity * factor + Number.EPSILON) * 10) / 10
            : null;
          return {
            id: ing.id || null,
            name: ing.name,
            quantity: scaled,
            unit: typeof ing.unit === 'string' ? ing.unit.trim() : '',
            source: recipe.title,
            fromRecipe: true
          };
        });

        const result = addItemsToShoppingDraft(entries);

        if (recipeShoppingToast) {
          clearElement(recipeShoppingToast);
          const msg = document.createElement('span');
          msg.textContent = result.addedCount + ' ingrédients ajoutés pour ' + formatQuantity(currentAmount) + ' ' + yieldUnit + '.';
          const link = document.createElement('a');
          link.className = 'toast-link';
          link.href = './courses.html';
          link.textContent = 'Voir la liste de courses →';
          recipeShoppingToast.appendChild(msg);
          recipeShoppingToast.appendChild(link);
          recipeShoppingToast.hidden = false;

          if (toastTimerId) {
            window.clearTimeout(toastTimerId);
          }
          toastTimerId = window.setTimeout(function () {
            recipeShoppingToast.hidden = true;
          }, 7000);
        }
      });
    }

    /* --- Commentaire général (affiché uniquement si non nul / non vide) --- */
    if (typeof recipe.generalComment === 'string' && recipe.generalComment.trim().length > 0) {
      commentTextEl.textContent = recipe.generalComment.trim();
      commentSection.hidden = false;
    } else {
      commentSection.hidden = true;
    }

    /* --- Gestion du scroll horizontal fluide et de l'ombre portée sticky --- */
    function syncHorizontalScrollUI() {
      if (!tableScrollEl) {
        return;
      }
      const maxScroll = Math.max(0, tableScrollEl.scrollWidth - tableScrollEl.clientWidth);
      const isOverflowing = maxScroll > 2;
      const scrollLeft = tableScrollEl.scrollLeft;

      tableScrollEl.classList.toggle('is-scrolled-x', scrollLeft > 2);

      if (scrollControlsEl) {
        scrollControlsEl.hidden = !isOverflowing;
      }
      if (scrollLeftBtn) {
        scrollLeftBtn.disabled = scrollLeft <= 2;
      }
      if (scrollRightBtn) {
        scrollRightBtn.disabled = scrollLeft >= maxScroll - 2;
      }
    }

    tableScrollEl.addEventListener('scroll', syncHorizontalScrollUI, { passive: true });
    window.addEventListener('resize', syncHorizontalScrollUI, { passive: true });

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(syncHorizontalScrollUI);
      ro.observe(tableScrollEl);
      ro.observe(tableEl);
    }

    if (scrollLeftBtn) {
      scrollLeftBtn.addEventListener('click', function () {
        tableScrollEl.scrollBy({ left: -220, behavior: 'smooth' });
      });
    }

    if (scrollRightBtn) {
      scrollRightBtn.addEventListener('click', function () {
        tableScrollEl.scrollBy({ left: 220, behavior: 'smooth' });
      });
    }

    // Synchronisation initiale après mise en page
    window.requestAnimationFrame(syncHorizontalScrollUI);
  }

  /* ========================================================================
     Page catalogue des prix (prix.html)
     ======================================================================== */

  async function initPricesPage() {
    const statusBanner = document.getElementById('status-banner');
    const contentSection = document.getElementById('prices-content');
    const metaEl = document.getElementById('prices-meta');
    const currencySymbolEl = document.getElementById('prices-currency-symbol');
    const searchInput = document.getElementById('price-search');
    const searchClearBtn = document.getElementById('price-search-clear');
    const countEl = document.getElementById('price-count');
    const overridesBadgeEl = document.getElementById('local-overrides-badge');
    const resetBtn = document.getElementById('prices-reset-btn');
    const tbodyEl = document.getElementById('prices-tbody');
    const emptyStateEl = document.getElementById('empty-price-search');
    const emptyQueryEl = document.getElementById('empty-price-query');
    const emptyResetBtn = document.getElementById('empty-price-reset');

    if (!statusBanner || !contentSection || !tbodyEl) {
      return;
    }

    showLoadingBanner(statusBanner, 'Chargement du catalogue des prix…');

    let catalog;
    try {
      catalog = await loadPricesCatalog();
    } catch (error) {
      showErrorBanner(statusBanner, buildFetchErrorOptions(error, 'prices'));
      return;
    }

    hideBanner(statusBanner);
    contentSection.hidden = false;

    const currency = catalog.currency;
    if (currencySymbolEl) {
      currencySymbolEl.textContent = getCurrencySymbol(currency);
    }

    if (metaEl) {
      const parts = [];
      if (catalog.updatedAt) {
        parts.push('Référence mise à jour le ' + formatIsoDate(catalog.updatedAt));
      }
      parts.push('Devise : ' + currency);
      metaEl.textContent = parts.join(' · ');
    }

    const baseItems = catalog.baseItems;
    let overrides = Object.assign({}, catalog.overrides);

    const sortedIds = Object.keys(baseItems).sort(function (a, b) {
      const nameA = (baseItems[a] && baseItems[a].name) || a;
      const nameB = (baseItems[b] && baseItems[b].name) || b;
      return nameA.localeCompare(nameB, 'fr', { sensitivity: 'base' });
    });

    const rowRefs = [];

    function getEffectiveItem(id) {
      const base = baseItems[id];
      const ov = overrides[id];
      const price = ov && typeof ov.price === 'number' && Number.isFinite(ov.price) ? ov.price : base.price;
      const perQuantity = ov && typeof ov.perQuantity === 'number' && Number.isFinite(ov.perQuantity) ? ov.perQuantity : base.perQuantity;
      return {
        name: base.name || id,
        price: price,
        unit: base.unit || '',
        perQuantity: perQuantity
      };
    }

    function isItemOverridden(id) {
      const base = baseItems[id];
      const ov = overrides[id];
      if (!ov) {
        return false;
      }
      const priceChanged = typeof ov.price === 'number' && Math.abs(ov.price - base.price) > 1e-6;
      const qtyChanged = typeof ov.perQuantity === 'number' && Math.abs(ov.perQuantity - base.perQuantity) > 1e-6;
      return priceChanged || qtyChanged;
    }

    function syncOverridesSummary() {
      let modifiedCount = 0;
      sortedIds.forEach(function (id) {
        if (isItemOverridden(id)) {
          modifiedCount += 1;
        }
      });

      if (overridesBadgeEl) {
        if (modifiedCount > 0) {
          overridesBadgeEl.hidden = false;
          overridesBadgeEl.textContent = modifiedCount === 1
            ? '1 prix modifié localement'
            : modifiedCount + ' prix modifiés localement';
        } else {
          overridesBadgeEl.hidden = true;
        }
      }

      if (resetBtn) {
        resetBtn.disabled = modifiedCount === 0;
      }
    }

    function updateRowDisplay(ref) {
      const effective = getEffectiveItem(ref.id);
      const modified = isItemOverridden(ref.id);

      ref.unitPriceEl.textContent = formatNormalizedUnitPrice(effective, currency);
      ref.tr.classList.toggle('is-modified', modified);

      ref.statusEl.className = modified ? 'price-status-pill is-modified' : 'price-status-pill';
      ref.statusEl.textContent = modified ? 'Modifié' : 'Par défaut';
    }

    function handleFieldChange(ref) {
      const base = baseItems[ref.id];
      const rawPrice = String(ref.priceInput.value || '').trim().replace(',', '.');
      const rawQty = String(ref.qtyInput.value || '').trim().replace(',', '.');

      const parsedPrice = rawPrice === '' ? NaN : Number(rawPrice);
      const parsedQty = rawQty === '' ? NaN : Number(rawQty);

      const priceValid = Number.isFinite(parsedPrice) && parsedPrice >= 0;
      const qtyValid = Number.isFinite(parsedQty) && parsedQty > 0;

      ref.priceInput.classList.toggle('is-invalid', !priceValid);
      ref.qtyInput.classList.toggle('is-invalid', !qtyValid);

      if (!priceValid || !qtyValid) {
        return;
      }

      const nextOv = {};
      if (Math.abs(parsedPrice - base.price) > 1e-6) {
        nextOv.price = Math.round((parsedPrice + Number.EPSILON) * 10000) / 10000;
      }
      if (Math.abs(parsedQty - base.perQuantity) > 1e-6) {
        nextOv.perQuantity = Math.round((parsedQty + Number.EPSILON) * 10000) / 10000;
      }

      if (Object.keys(nextOv).length > 0) {
        overrides[ref.id] = nextOv;
      } else {
        delete overrides[ref.id];
      }

      writePriceOverrides(overrides);
      updateRowDisplay(ref);
      syncOverridesSummary();
    }

    function renderRows() {
      clearElement(tbodyEl);
      rowRefs.length = 0;

      const fragment = document.createDocumentFragment();

      sortedIds.forEach(function (id) {
        const effective = getEffectiveItem(id);
        const tr = document.createElement('tr');
        tr.dataset.ingredientId = id;

        // Colonne Ingrédient
        const nameTd = document.createElement('td');
        nameTd.className = 'price-col-name';
        nameTd.dataset.label = 'Ingrédient';

        const nameWrap = document.createElement('div');
        nameWrap.className = 'price-name-wrap';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'price-ingredient-name';
        nameSpan.textContent = effective.name;

        const idCode = document.createElement('code');
        idCode.className = 'price-id-tag';
        idCode.textContent = id;

        nameWrap.appendChild(nameSpan);
        nameWrap.appendChild(idCode);
        nameTd.appendChild(nameWrap);

        // Colonne Prix
        const priceTd = document.createElement('td');
        priceTd.className = 'price-col-input';
        priceTd.dataset.label = 'Prix (' + getCurrencySymbol(currency) + ')';

        const priceInput = document.createElement('input');
        priceInput.type = 'number';
        priceInput.step = '0.01';
        priceInput.min = '0';
        priceInput.inputMode = 'decimal';
        priceInput.className = 'price-number-input';
        priceInput.value = String(effective.price);
        priceInput.setAttribute('aria-label', 'Prix pour ' + effective.name + ' en ' + currency);
        priceTd.appendChild(priceInput);

        // Colonne Quantité de référence
        const qtyTd = document.createElement('td');
        qtyTd.className = 'price-col-input';
        qtyTd.dataset.label = 'Quantité de référence';

        const qtyInput = document.createElement('input');
        qtyInput.type = 'number';
        qtyInput.step = 'any';
        qtyInput.min = '0.01';
        qtyInput.inputMode = 'decimal';
        qtyInput.className = 'price-number-input';
        qtyInput.value = String(effective.perQuantity);
        qtyInput.setAttribute('aria-label', 'Quantité de référence pour ' + effective.name);
        qtyTd.appendChild(qtyInput);

        // Colonne Unité
        const unitTd = document.createElement('td');
        unitTd.className = 'price-col-unit';
        unitTd.dataset.label = 'Unité';
        unitTd.textContent = effective.unit || 'unité';

        // Colonne Prix ramené
        const unitPriceTd = document.createElement('td');
        unitPriceTd.className = 'price-col-unitprice';
        unitPriceTd.dataset.label = 'Prix ramené';

        // Colonne État
        const statusTd = document.createElement('td');
        statusTd.className = 'price-col-status';
        statusTd.dataset.label = 'État';

        const statusPill = document.createElement('span');
        statusTd.appendChild(statusPill);

        tr.appendChild(nameTd);
        tr.appendChild(priceTd);
        tr.appendChild(qtyTd);
        tr.appendChild(unitTd);
        tr.appendChild(unitPriceTd);
        tr.appendChild(statusTd);

        const ref = {
          id: id,
          searchKey: normalizeText(effective.name + ' ' + id + ' ' + effective.unit),
          tr: tr,
          priceInput: priceInput,
          qtyInput: qtyInput,
          unitPriceEl: unitPriceTd,
          statusEl: statusPill
        };

        priceInput.addEventListener('input', function () {
          handleFieldChange(ref);
        });
        qtyInput.addEventListener('input', function () {
          handleFieldChange(ref);
        });

        priceInput.addEventListener('blur', function () {
          if (priceInput.classList.contains('is-invalid')) {
            priceInput.value = String(getEffectiveItem(id).price);
            priceInput.classList.remove('is-invalid');
          }
        });
        qtyInput.addEventListener('blur', function () {
          if (qtyInput.classList.contains('is-invalid')) {
            qtyInput.value = String(getEffectiveItem(id).perQuantity);
            qtyInput.classList.remove('is-invalid');
          }
        });

        updateRowDisplay(ref);
        rowRefs.push(ref);
        fragment.appendChild(tr);
      });

      tbodyEl.appendChild(fragment);
      syncOverridesSummary();
    }

    function applyFilter(query) {
      const rawQuery = String(query || '').trim();
      const normQuery = normalizeText(rawQuery);
      let visibleCount = 0;

      rowRefs.forEach(function (ref) {
        const match = !normQuery || ref.searchKey.includes(normQuery);
        ref.tr.hidden = !match;
        if (match) {
          visibleCount += 1;
        }
      });

      if (searchClearBtn) {
        searchClearBtn.hidden = rawQuery.length === 0;
      }

      if (countEl) {
        if (!normQuery) {
          countEl.textContent = rowRefs.length <= 1
            ? rowRefs.length + ' ingrédient référencé'
            : rowRefs.length + ' ingrédients référencés';
        } else {
          const label = visibleCount <= 1 ? 'ingrédient trouvé' : 'ingrédients trouvés';
          countEl.textContent = visibleCount + ' ' + label + ' sur ' + rowRefs.length;
        }
      }

      if (emptyStateEl) {
        emptyStateEl.hidden = !(visibleCount === 0 && rowRefs.length > 0);
      }
      if (emptyQueryEl) {
        emptyQueryEl.textContent = 'Filtre actif : « ' + rawQuery + ' »';
      }
    }

    function resetSearch() {
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      applyFilter('');
    }

    if (searchInput) {
      searchInput.addEventListener('input', function () {
        applyFilter(searchInput.value);
      });
      searchInput.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && searchInput.value) {
          event.preventDefault();
          resetSearch();
        }
      });
    }

    if (searchClearBtn) {
      searchClearBtn.addEventListener('click', resetSearch);
    }

    if (emptyResetBtn) {
      emptyResetBtn.addEventListener('click', resetSearch);
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        overrides = {};
        clearPriceOverrides();
        rowRefs.forEach(function (ref) {
          const base = baseItems[ref.id];
          ref.priceInput.value = String(base.price);
          ref.qtyInput.value = String(base.perQuantity);
          ref.priceInput.classList.remove('is-invalid');
          ref.qtyInput.classList.remove('is-invalid');
          updateRowDisplay(ref);
        });
        syncOverridesSummary();
      });
    }

    renderRows();
    applyFilter(searchInput ? searchInput.value : '');
  }

  /* ========================================================================
     Page Mon placard (placard.html)
     ======================================================================== */

  async function initPantryPage() {
    const statusBanner = document.getElementById('status-banner');
    const contentEl = document.getElementById('pantry-content');
    const summaryEl = document.getElementById('pantry-summary');
    const searchInput = document.getElementById('pantry-search');
    const searchClearBtn = document.getElementById('pantry-search-clear');
    const countEl = document.getElementById('pantry-count');
    const checkAllBtn = document.getElementById('pantry-check-all');
    const clearAllBtn = document.getElementById('pantry-clear-all');
    const listEl = document.getElementById('pantry-list');
    const emptySearchEl = document.getElementById('empty-pantry-search');
    const emptyQueryEl = document.getElementById('empty-pantry-query');
    const emptyResetBtn = document.getElementById('empty-pantry-reset');
    const readyCountBadge = document.getElementById('ready-count-badge');
    const readyListEl = document.getElementById('ready-recipes-list');
    const readyEmptyEl = document.getElementById('ready-recipes-empty');
    const almostCountBadge = document.getElementById('almost-count-badge');
    const almostListEl = document.getElementById('almost-recipes-list');
    const almostEmptyEl = document.getElementById('almost-recipes-empty');
    const thresholdSelect = document.getElementById('missing-threshold');

    if (!statusBanner || !contentEl || !listEl) {
      return;
    }

    showLoadingBanner(statusBanner, 'Chargement des ingrédients et des recettes…');

    let loadedRecipes = [];
    let pricesItems = {};
    try {
      const [indexRes, pricesRes] = await Promise.allSettled([
        fetchJson(INDEX_URL),
        fetchJson(PRICES_URL)
      ]);

      if (pricesRes.status === 'fulfilled' && pricesRes.value && pricesRes.value.items && typeof pricesRes.value.items === 'object') {
        pricesItems = pricesRes.value.items;
      }

      if (indexRes.status !== 'fulfilled') {
        if (Object.keys(pricesItems).length === 0) {
          throw indexRes.reason;
        }
      } else {
        const indexData = indexRes.value;
        const indexList = Array.isArray(indexData)
          ? indexData
          : (Array.isArray(indexData.recipes) ? indexData.recipes : []);

        const validIndex = indexList.filter(function (item) {
          return item && typeof item.slug === 'string' && typeof item.title === 'string';
        });

        const results = await Promise.allSettled(
          validIndex.map(function (item) {
            return fetchJson(RECIPES_DIR + '/' + encodeURIComponent(item.slug) + '.json');
          })
        );

        results.forEach(function (res, i) {
          if (res.status === 'fulfilled' && res.value) {
            loadedRecipes.push(res.value);
          } else {
            loadedRecipes.push({
              slug: validIndex[i].slug,
              title: validIndex[i].title,
              ingredients: []
            });
          }
        });
      }
    } catch (error) {
      showErrorBanner(statusBanner, buildFetchErrorOptions(error, 'pantry'));
      return;
    }

    hideBanner(statusBanner);

    // Construit la liste unique des ingrédients par id (catalogue prices.json + toutes les recettes)
    const ingredientMap = new Map();

    Object.keys(pricesItems).forEach(function (rawId) {
      const id = String(rawId || '').trim();
      if (!id) {
        return;
      }
      const item = pricesItems[rawId];
      ingredientMap.set(id, {
        id: id,
        name: formatIngredientDisplayName(item && item.name, id),
        recipeCount: 0
      });
    });

    loadedRecipes.forEach(function (recipe) {
      const seenInRecipe = new Set();
      (Array.isArray(recipe.ingredients) ? recipe.ingredients : []).forEach(function (ing) {
        if (!ing || typeof ing.id !== 'string' || !ing.id.trim()) {
          return;
        }
        const id = ing.id.trim();
        if (!ingredientMap.has(id)) {
          ingredientMap.set(id, {
            id: id,
            name: formatIngredientDisplayName(ing.name, id),
            recipeCount: 0
          });
        }
        if (!seenInRecipe.has(id)) {
          seenInRecipe.add(id);
          ingredientMap.get(id).recipeCount += 1;
        }
      });
    });

    const allIngredients = Array.from(ingredientMap.values()).sort(function (a, b) {
      return a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
    });

    if (allIngredients.length === 0) {
      showErrorBanner(statusBanner, {
        title: 'Aucun ingrédient trouvé',
        paragraphs: ['Les recettes chargées ne contiennent aucun ingrédient référencé.'],
        showBackLink: true
      });
      return;
    }

    contentEl.hidden = false;

    const availableIds = readPantryIds();
    const itemRefs = [];

    function updateSummaryAndButtons() {
      let checkedInCatalog = 0;
      allIngredients.forEach(function (ing) {
        if (availableIds.has(ing.id)) {
          checkedInCatalog += 1;
        }
      });

      if (summaryEl) {
        summaryEl.textContent = checkedInCatalog + ' sur ' + allIngredients.length + ' ingrédients disponibles dans votre placard';
      }

      if (checkAllBtn) {
        checkAllBtn.disabled = checkedInCatalog === allIngredients.length;
      }
      if (clearAllBtn) {
        clearAllBtn.disabled = checkedInCatalog === 0;
      }
    }

    function createSuggestionCard(entry, isReady) {
      const card = document.createElement('a');
      card.className = isReady ? 'suggestion-card suggestion-card--ready' : 'suggestion-card';
      card.href = './recette.html?slug=' + encodeURIComponent(entry.recipe.slug);

      const header = document.createElement('div');
      header.className = 'suggestion-card-top';

      const title = document.createElement('h3');
      title.className = 'suggestion-card-title';
      title.textContent = entry.recipe.title;

      const statusTag = document.createElement('span');
      statusTag.className = isReady
        ? 'suggestion-status suggestion-status--ready'
        : 'suggestion-status suggestion-status--almost';
      statusTag.textContent = isReady
        ? entry.eval.totalCount + ' / ' + entry.eval.totalCount + ' ingrédients'
        : (entry.eval.missingCount === 1 ? '1 manquant' : entry.eval.missingCount + ' manquants');

      header.appendChild(title);
      header.appendChild(statusTag);
      card.appendChild(header);

      if (!isReady && entry.eval.missingIngredients.length > 0) {
        const missingWrap = document.createElement('div');
        missingWrap.className = 'suggestion-missing-list';

        const missingLabel = document.createElement('span');
        missingLabel.className = 'suggestion-missing-label';
        missingLabel.textContent = 'Manque :';
        missingWrap.appendChild(missingLabel);

        entry.eval.missingIngredients.forEach(function (ing) {
          const pill = document.createElement('span');
          pill.className = 'suggestion-missing-pill';
          pill.textContent = ing.name;
          missingWrap.appendChild(pill);
        });

        card.appendChild(missingWrap);
      }

      const footer = document.createElement('span');
      footer.className = 'suggestion-card-cta';
      footer.textContent = 'Ouvrir la recette →';
      card.appendChild(footer);

      return card;
    }

    function renderSuggestions() {
      const maxMissing = thresholdSelect ? Math.max(1, Number(thresholdSelect.value) || 2) : 2;
      const ready = [];
      const almost = [];

      loadedRecipes.forEach(function (recipe) {
        const evaluation = evaluateRecipePantry(recipe, availableIds);
        if (evaluation.totalCount === 0) {
          return;
        }
        if (evaluation.missingCount === 0) {
          ready.push({ recipe: recipe, eval: evaluation });
        } else if (evaluation.missingCount >= 1 && evaluation.missingCount <= maxMissing) {
          almost.push({ recipe: recipe, eval: evaluation });
        }
      });

      ready.sort(function (a, b) {
        return a.recipe.title.localeCompare(b.recipe.title, 'fr', { sensitivity: 'base' });
      });

      almost.sort(function (a, b) {
        if (a.eval.missingCount !== b.eval.missingCount) {
          return a.eval.missingCount - b.eval.missingCount;
        }
        return a.recipe.title.localeCompare(b.recipe.title, 'fr', { sensitivity: 'base' });
      });

      if (readyCountBadge) {
        readyCountBadge.textContent = String(ready.length);
      }
      if (almostCountBadge) {
        almostCountBadge.textContent = String(almost.length);
      }

      if (readyListEl) {
        clearElement(readyListEl);
        const frag = document.createDocumentFragment();
        ready.forEach(function (entry) {
          frag.appendChild(createSuggestionCard(entry, true));
        });
        readyListEl.appendChild(frag);
      }
      if (readyEmptyEl) {
        readyEmptyEl.hidden = ready.length > 0;
      }

      if (almostListEl) {
        clearElement(almostListEl);
        const frag = document.createDocumentFragment();
        almost.forEach(function (entry) {
          frag.appendChild(createSuggestionCard(entry, false));
        });
        almostListEl.appendChild(frag);
      }
      if (almostEmptyEl) {
        almostEmptyEl.hidden = almost.length > 0;
      }
    }

    function renderIngredients() {
      clearElement(listEl);
      itemRefs.length = 0;

      const frag = document.createDocumentFragment();

      allIngredients.forEach(function (ing) {
        const isChecked = availableIds.has(ing.id);

        const row = document.createElement('div');
        row.className = isChecked ? 'pantry-item is-available' : 'pantry-item';
        row.dataset.ingredientId = ing.id;

        const toggleLabel = document.createElement('label');
        toggleLabel.className = 'pantry-item-toggle';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'pantry-checkbox';
        checkbox.checked = isChecked;

        const body = document.createElement('span');
        body.className = 'pantry-item-body';

        const nameEl = document.createElement('span');
        nameEl.className = 'pantry-item-name';
        nameEl.textContent = ing.name;

        const subEl = document.createElement('span');
        subEl.className = 'pantry-item-sub';
        subEl.textContent = ing.recipeCount === 0
          ? 'Catalogue'
          : (ing.recipeCount === 1 ? '1 recette' : ing.recipeCount + ' recettes');

        body.appendChild(nameEl);
        body.appendChild(subEl);

        toggleLabel.appendChild(checkbox);
        toggleLabel.appendChild(body);

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'pantry-add-shopping-btn';
        addBtn.textContent = '+ Courses';
        addBtn.setAttribute('aria-label', 'Ajouter ' + ing.name + ' à la liste de courses');

        let feedbackTimer = null;
        addBtn.addEventListener('click', function () {
          addItemsToShoppingDraft([{
            id: ing.id,
            name: ing.name,
            quantity: null,
            unit: '',
            source: 'Mon placard',
            fromRecipe: false
          }]);
          addBtn.textContent = 'Ajouté ✓';
          addBtn.classList.add('is-added');
          if (feedbackTimer) {
            window.clearTimeout(feedbackTimer);
          }
          feedbackTimer = window.setTimeout(function () {
            addBtn.textContent = '+ Courses';
            addBtn.classList.remove('is-added');
          }, 1800);
        });

        row.appendChild(toggleLabel);
        row.appendChild(addBtn);

        checkbox.addEventListener('change', function () {
          if (checkbox.checked) {
            availableIds.add(ing.id);
          } else {
            availableIds.delete(ing.id);
          }
          row.classList.toggle('is-available', checkbox.checked);
          writePantryIds(availableIds);
          updateSummaryAndButtons();
          renderSuggestions();
        });

        itemRefs.push({
          id: ing.id,
          searchKey: normalizeText(ing.name + ' ' + ing.id),
          label: row,
          checkbox: checkbox
        });

        frag.appendChild(row);
      });

      listEl.appendChild(frag);
      updateSummaryAndButtons();
      renderSuggestions();
    }

    function applyFilter(query) {
      const rawQuery = String(query || '').trim();
      const normQuery = normalizeText(rawQuery);
      let visibleCount = 0;

      itemRefs.forEach(function (ref) {
        const match = !normQuery || ref.searchKey.includes(normQuery);
        ref.label.hidden = !match;
        if (match) {
          visibleCount += 1;
        }
      });

      if (searchClearBtn) {
        searchClearBtn.hidden = rawQuery.length === 0;
      }

      if (countEl) {
        if (!normQuery) {
          countEl.textContent = itemRefs.length <= 1
            ? itemRefs.length + ' ingrédient'
            : itemRefs.length + ' ingrédients';
        } else {
          const label = visibleCount <= 1 ? 'ingrédient trouvé' : 'ingrédients trouvés';
          countEl.textContent = visibleCount + ' ' + label + ' sur ' + itemRefs.length;
        }
      }

      if (emptySearchEl) {
        emptySearchEl.hidden = !(visibleCount === 0 && itemRefs.length > 0);
      }
      if (emptyQueryEl) {
        emptyQueryEl.textContent = 'Filtre actif : « ' + rawQuery + ' »';
      }
    }

    function resetSearch() {
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      applyFilter('');
    }

    if (searchInput) {
      searchInput.addEventListener('input', function () {
        applyFilter(searchInput.value);
      });
      searchInput.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && searchInput.value) {
          event.preventDefault();
          resetSearch();
        }
      });
    }

    if (searchClearBtn) {
      searchClearBtn.addEventListener('click', resetSearch);
    }

    if (emptyResetBtn) {
      emptyResetBtn.addEventListener('click', resetSearch);
    }

    if (checkAllBtn) {
      checkAllBtn.addEventListener('click', function () {
        itemRefs.forEach(function (ref) {
          availableIds.add(ref.id);
          ref.checkbox.checked = true;
          ref.label.classList.add('is-available');
        });
        writePantryIds(availableIds);
        updateSummaryAndButtons();
        renderSuggestions();
      });
    }

    if (clearAllBtn) {
      clearAllBtn.addEventListener('click', function () {
        availableIds.clear();
        itemRefs.forEach(function (ref) {
          ref.checkbox.checked = false;
          ref.label.classList.remove('is-available');
        });
        writePantryIds(availableIds);
        updateSummaryAndButtons();
        renderSuggestions();
      });
    }

    if (thresholdSelect) {
      thresholdSelect.addEventListener('change', renderSuggestions);
    }

    renderIngredients();
    applyFilter(searchInput ? searchInput.value : '');
  }

  /* ========================================================================
     Page Liste de courses (courses.html)
     ======================================================================== */

  async function initShoppingPage() {
    const toastEl = document.getElementById('shopping-toast');
    const draftSection = document.getElementById('draft-section');
    const draftCountBadge = document.getElementById('draft-count-badge');
    const draftPantryAlertBadge = document.getElementById('draft-pantry-alert-badge');
    const clearDraftBtn = document.getElementById('clear-draft-btn');
    const validateListBtn = document.getElementById('validate-list-btn');
    const manualForm = document.getElementById('manual-add-form');
    const manualNameInput = document.getElementById('manual-name');
    const manualQtyInput = document.getElementById('manual-qty');
    const manualUnitInput = document.getElementById('manual-unit');
    const draftListEl = document.getElementById('draft-list');
    const draftEmptyEl = document.getElementById('draft-empty');

    const validatedSection = document.getElementById('validated-section');
    const validatedCountBadge = document.getElementById('validated-count-badge');
    const validatedMetaEl = document.getElementById('validated-meta');
    const reeditBtn = document.getElementById('reedit-validated-btn');
    const clearCheckedBtn = document.getElementById('clear-checked-validated-btn');
    const validatedCostBar = document.getElementById('validated-cost-bar');
    const validatedCostTotalEl = document.getElementById('validated-cost-total');
    const validatedCostNoteEl = document.getElementById('validated-cost-note');
    const validatedListEl = document.getElementById('validated-list');
    const validatedEmptyEl = document.getElementById('validated-empty');

    if (!draftListEl || !validatedListEl) {
      return;
    }

    let state = readShoppingState();
    const availablePantryIds = readPantryIds();
    let pricesCatalog = null;
    let toastTimer = null;

    function showToast(message) {
      if (!toastEl) {
        return;
      }
      toastEl.textContent = message;
      toastEl.hidden = false;
      if (toastTimer) {
        window.clearTimeout(toastTimer);
      }
      toastTimer = window.setTimeout(function () {
        toastEl.hidden = true;
      }, 4500);
    }

    function isItemInPantryFromRecipe(item) {
      return Boolean(item && item.fromRecipe && item.id && availablePantryIds.has(item.id));
    }

    function renderDraft() {
      const items = state.draft;
      clearElement(draftListEl);

      if (draftCountBadge) {
        draftCountBadge.textContent = String(items.length);
      }

      if (clearDraftBtn) {
        clearDraftBtn.disabled = items.length === 0;
      }
      if (validateListBtn) {
        validateListBtn.disabled = items.length === 0;
      }

      if (draftEmptyEl) {
        draftEmptyEl.hidden = items.length > 0;
      }

      let pantryMatchCount = 0;
      const frag = document.createDocumentFragment();

      items.forEach(function (item) {
        const inPantry = isItemInPantryFromRecipe(item);
        if (inPantry) {
          pantryMatchCount += 1;
        }

        const row = document.createElement('div');
        row.className = inPantry ? 'draft-item is-in-pantry' : 'draft-item';
        row.dataset.uid = item.uid;

        const info = document.createElement('div');
        info.className = 'draft-item-info';

        const titleRow = document.createElement('div');
        titleRow.className = 'draft-item-title-row';

        const nameEl = document.createElement('span');
        nameEl.className = 'draft-item-name';
        nameEl.textContent = item.name;
        titleRow.appendChild(nameEl);

        if (inPantry) {
          const alertBadge = document.createElement('span');
          alertBadge.className = 'draft-pantry-badge';
          alertBadge.textContent = 'Déjà dans mon placard — vérifier';
          titleRow.appendChild(alertBadge);
        }

        info.appendChild(titleRow);

        if (item.sources && item.sources.length > 0) {
          const sourcesRow = document.createElement('div');
          sourcesRow.className = 'draft-sources';
          item.sources.forEach(function (src) {
            const pill = document.createElement('span');
            pill.className = 'draft-source-pill';
            pill.textContent = src;
            sourcesRow.appendChild(pill);
          });
          info.appendChild(sourcesRow);
        }

        const controls = document.createElement('div');
        controls.className = 'draft-item-controls';

        const qtyInput = document.createElement('input');
        qtyInput.type = 'number';
        qtyInput.step = 'any';
        qtyInput.min = '0';
        qtyInput.inputMode = 'decimal';
        qtyInput.className = 'draft-qty-input';
        qtyInput.placeholder = 'Qté';
        qtyInput.value = item.quantity !== null ? String(item.quantity) : '';
        qtyInput.setAttribute('aria-label', 'Quantité pour ' + item.name);

        qtyInput.addEventListener('input', function () {
          const raw = String(qtyInput.value || '').trim().replace(',', '.');
          if (raw === '') {
            item.quantity = null;
            qtyInput.classList.remove('is-invalid');
            writeShoppingState(state);
            return;
          }
          const parsed = Number(raw);
          if (Number.isFinite(parsed) && parsed >= 0) {
            item.quantity = Math.round((parsed + Number.EPSILON) * 100) / 100;
            qtyInput.classList.remove('is-invalid');
            writeShoppingState(state);
          } else {
            qtyInput.classList.add('is-invalid');
          }
        });

        const unitInput = document.createElement('input');
        unitInput.type = 'text';
        unitInput.className = 'draft-unit-input';
        unitInput.placeholder = 'Unité';
        unitInput.value = item.unit || '';
        unitInput.setAttribute('aria-label', 'Unité pour ' + item.name);

        unitInput.addEventListener('input', function () {
          item.unit = unitInput.value.trim();
          writeShoppingState(state);
        });

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'icon-btn draft-remove-btn';
        removeBtn.setAttribute('aria-label', 'Supprimer ' + item.name + ' de la liste provisoire');
        removeBtn.appendChild(
          createSvgIcon([
            { tag: 'line', attrs: { x1: '18', y1: '6', x2: '6', y2: '18' } },
            { tag: 'line', attrs: { x1: '6', y1: '6', x2: '18', y2: '18' } }
          ], 17)
        );

        removeBtn.addEventListener('click', function () {
          state.draft = state.draft.filter(function (entry) {
            return entry.uid !== item.uid;
          });
          writeShoppingState(state);
          renderDraft();
        });

        controls.appendChild(qtyInput);
        controls.appendChild(unitInput);
        controls.appendChild(removeBtn);

        row.appendChild(info);
        row.appendChild(controls);
        frag.appendChild(row);
      });

      draftListEl.appendChild(frag);

      if (draftPantryAlertBadge) {
        if (pantryMatchCount > 0) {
          draftPantryAlertBadge.hidden = false;
          draftPantryAlertBadge.textContent = pantryMatchCount === 1
            ? '1 déjà dans le placard'
            : pantryMatchCount + ' déjà dans le placard';
        } else {
          draftPantryAlertBadge.hidden = true;
        }
      }
    }

    function renderValidated() {
      const validated = state.validated;
      const items = validated && Array.isArray(validated.items) ? validated.items : [];
      clearElement(validatedListEl);

      const checkedCount = items.filter(function (it) { return it.checked; }).length;

      if (validatedCountBadge) {
        validatedCountBadge.textContent = String(items.length);
      }

      if (reeditBtn) {
        reeditBtn.disabled = items.length === 0;
      }
      if (clearCheckedBtn) {
        clearCheckedBtn.disabled = checkedCount === 0;
      }
      if (validatedEmptyEl) {
        validatedEmptyEl.hidden = items.length > 0;
      }

      if (validatedMetaEl) {
        if (items.length === 0) {
          validatedMetaEl.textContent = 'Aucune liste validée pour le moment.';
        } else {
          const dateLabel = validated.validatedAt ? 'Validée le ' + formatDateTimeFr(validated.validatedAt) : 'Liste validée';
          validatedMetaEl.textContent = dateLabel + ' · ' + checkedCount + ' / ' + items.length + ' cochés';
        }
      }

      if (items.length === 0) {
        if (validatedCostBar) {
          validatedCostBar.hidden = true;
        }
        return;
      }

      const priceItems = pricesCatalog ? pricesCatalog.items : null;
      const currency = pricesCatalog ? pricesCatalog.currency : 'EUR';
      let totalEstimated = 0;
      let pricedItemsCount = 0;

      const frag = document.createDocumentFragment();

      items.forEach(function (item) {
        let itemCost = null;
        if (priceItems && item.id && item.quantity !== null) {
          const res = computeIngredientCost({ id: item.id, unit: item.unit || null }, item.quantity, priceItems);
          if (res.status === 'ok') {
            itemCost = res.cost;
            totalEstimated += res.cost;
            pricedItemsCount += 1;
          }
        }

        const label = document.createElement('label');
        label.className = item.checked ? 'validated-item is-checked' : 'validated-item';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'pantry-checkbox';
        checkbox.checked = Boolean(item.checked);

        const body = document.createElement('span');
        body.className = 'validated-item-body';

        const mainLine = document.createElement('span');
        mainLine.className = 'validated-item-main';

        if (item.quantity !== null) {
          const qtySpan = document.createElement('span');
          qtySpan.className = 'validated-item-qty';
          qtySpan.textContent = formatQuantity(item.quantity) + (item.unit ? ' ' + item.unit : '');
          mainLine.appendChild(qtySpan);
        } else if (item.unit) {
          const unitSpan = document.createElement('span');
          unitSpan.className = 'validated-item-qty';
          unitSpan.textContent = item.unit;
          mainLine.appendChild(unitSpan);
        }

        const nameSpan = document.createElement('span');
        nameSpan.className = 'validated-item-name';
        nameSpan.textContent = item.name;
        mainLine.appendChild(nameSpan);

        body.appendChild(mainLine);

        if (item.sources && item.sources.length > 0) {
          const srcSpan = document.createElement('span');
          srcSpan.className = 'validated-item-sources';
          srcSpan.textContent = item.sources.join(' · ');
          body.appendChild(srcSpan);
        }

        label.appendChild(checkbox);
        label.appendChild(body);

        if (itemCost !== null) {
          const costSpan = document.createElement('span');
          costSpan.className = 'validated-item-cost';
          costSpan.textContent = formatCurrency(itemCost, currency);
          label.appendChild(costSpan);
        }

        checkbox.addEventListener('change', function () {
          item.checked = checkbox.checked;
          writeShoppingState(state);
          renderValidated();
        });

        frag.appendChild(label);
      });

      validatedListEl.appendChild(frag);

      if (validatedCostBar) {
        if (pricedItemsCount > 0) {
          validatedCostBar.hidden = false;
          if (validatedCostTotalEl) {
            validatedCostTotalEl.textContent = formatCurrency(totalEstimated, currency);
          }
          if (validatedCostNoteEl) {
            if (pricedItemsCount === items.length) {
              validatedCostNoteEl.textContent = 'Estimation complète sur ' + pricedItemsCount + ' article' + (pricedItemsCount > 1 ? 's' : '');
            } else {
              validatedCostNoteEl.textContent = 'Estimation partielle (' + pricedItemsCount + ' / ' + items.length + ' articles avec prix et quantité)';
            }
          }
        } else {
          validatedCostBar.hidden = true;
        }
      }
    }

    if (manualForm) {
      manualForm.addEventListener('submit', function (event) {
        event.preventDefault();
        const name = manualNameInput ? manualNameInput.value.trim() : '';
        if (!name) {
          return;
        }
        const rawQty = manualQtyInput ? String(manualQtyInput.value || '').trim().replace(',', '.') : '';
        const parsedQty = rawQty === '' ? null : Number(rawQty);
        const qty = parsedQty !== null && Number.isFinite(parsedQty) && parsedQty >= 0 ? parsedQty : null;
        const unit = manualUnitInput ? manualUnitInput.value.trim() : '';

        addItemsToShoppingDraft([{
          id: null,
          name: name,
          quantity: qty,
          unit: unit,
          source: 'Ajout manuel',
          fromRecipe: false
        }]);

        state = readShoppingState();
        renderDraft();

        if (manualNameInput) {
          manualNameInput.value = '';
          manualNameInput.focus();
        }
        if (manualQtyInput) {
          manualQtyInput.value = '';
        }
        if (manualUnitInput) {
          manualUnitInput.value = '';
        }
      });
    }

    if (clearDraftBtn) {
      clearDraftBtn.addEventListener('click', function () {
        state.draft = [];
        writeShoppingState(state);
        renderDraft();
        showToast('Liste provisoire vidée.');
      });
    }

    if (validateListBtn) {
      validateListBtn.addEventListener('click', function () {
        if (state.draft.length === 0) {
          return;
        }
        state.validated = {
          validatedAt: new Date().toISOString(),
          items: state.draft.map(function (item) {
            return {
              uid: makeShoppingUid(),
              id: item.id,
              name: item.name,
              quantity: item.quantity,
              unit: item.unit,
              sources: item.sources.slice(),
              fromRecipe: Boolean(item.fromRecipe),
              checked: false
            };
          })
        };
        writeShoppingState(state);
        renderValidated();
        showToast('Liste validée ! Votre checklist est prête pour les courses.');
        if (validatedSection) {
          validatedSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    }

    if (reeditBtn) {
      reeditBtn.addEventListener('click', function () {
        if (!state.validated || !state.validated.items || state.validated.items.length === 0) {
          return;
        }
        state.draft = state.validated.items.map(function (item) {
          return {
            uid: makeShoppingUid(),
            id: item.id,
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            sources: item.sources.slice(),
            fromRecipe: Boolean(item.fromRecipe),
            checked: false
          };
        });
        writeShoppingState(state);
        renderDraft();
        showToast('Liste validée renvoyée vers la liste provisoire pour édition.');
        if (draftSection) {
          draftSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    }

    if (clearCheckedBtn) {
      clearCheckedBtn.addEventListener('click', function () {
        if (!state.validated || !Array.isArray(state.validated.items)) {
          return;
        }
        const remaining = state.validated.items.filter(function (item) {
          return !item.checked;
        });
        if (remaining.length === 0) {
          state.validated = null;
        } else {
          state.validated.items = remaining;
        }
        writeShoppingState(state);
        renderValidated();
        showToast('Éléments cochés effacés de la liste validée.');
      });
    }

    renderDraft();
    renderValidated();

    // Charge les prix (non bloquant) pour estimer le coût de la liste validée
    try {
      pricesCatalog = await loadPricesCatalog();
      renderValidated();
    } catch (_err) {
      // Ignore si prices.json est indisponible
    }
  }

  /* ========================================================================
     Point d'entrée
     ======================================================================== */

  document.addEventListener('DOMContentLoaded', function () {
    syncShoppingNavBadges();
    const page = document.body ? document.body.dataset.page : '';
    if (page === 'home') {
      initHomePage();
    } else if (page === 'recipe') {
      initRecipePage();
    } else if (page === 'prices') {
      initPricesPage();
    } else if (page === 'pantry') {
      initPantryPage();
    } else if (page === 'shopping') {
      initShoppingPage();
    }
  });
})();
