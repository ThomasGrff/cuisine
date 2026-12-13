(function () {
  'use strict';

  const INDEX_URL = './data/index.json';
  const RECIPES_DIR = './data/recipes';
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
          : 'Une erreur est survenue lors du chargement de la liste des recettes.',
        'Vérifiez que les fichiers JSON sont accessibles via un serveur local (Live Server ou npx serve) ou rechargez la page.'
      ],
      showBackLink: context === 'recipe'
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

    if (!listEl || !statusBanner) {
      return;
    }

    let allRecipes = [];

    function updateCount(shownCount, totalCount, hasQuery) {
      if (!countEl) {
        return;
      }
      if (!hasQuery) {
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
      const filtered = normQuery
        ? allRecipes.filter(function (recipe) {
            return normalizeText(recipe.title).includes(normQuery);
          })
        : allRecipes;

      clearElement(listEl);

      if (clearBtn) {
        clearBtn.hidden = rawQuery.length === 0;
      }

      updateCount(filtered.length, allRecipes.length, normQuery.length > 0);

      if (filtered.length === 0 && allRecipes.length > 0) {
        if (emptyState) {
          emptyState.hidden = false;
        }
        if (emptyQueryText) {
          emptyQueryText.textContent = 'Filtre actif : « ' + rawQuery + ' »';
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

        const cta = document.createElement('span');
        cta.className = 'recipe-card-cta';
        cta.textContent = 'Ouvrir la fiche';

        body.appendChild(title);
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
      renderRecipeList('');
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
    try {
      recipe = await fetchJson(RECIPES_DIR + '/' + encodeURIComponent(slug) + '.json');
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
    const quantityBindings = [];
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
     Point d'entrée
     ======================================================================== */

  document.addEventListener('DOMContentLoaded', function () {
    const page = document.body ? document.body.dataset.page : '';
    if (page === 'home') {
      initHomePage();
    } else if (page === 'recipe') {
      initRecipePage();
    }
  });
})();
