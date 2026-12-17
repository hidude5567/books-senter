(function () {
  "use strict";
  initTheme();

  /* on-page status/error banner — when something fails, the page SAYS SO
     instead of silently showing an empty shelf */
  var bootStatusEl = null;
  function setBootStatus(text, isError) {
    if (!bootStatusEl) bootStatusEl = document.getElementById("bootStatus");
    if (!bootStatusEl) return;
    if (!text) { bootStatusEl.hidden = true; return; }
    bootStatusEl.hidden = false;
    bootStatusEl.textContent = text;
    bootStatusEl.classList.toggle("boot-status-error", !!isError);
  }
  window.addEventListener("error", function (e) {
    setBootStatus("Script error: " + ((e && e.message) || "unknown") + " — tell the site owner this text", true);
  });
  window.addEventListener("unhandledrejection", function (e) {
    var r = e && e.reason;
    setBootStatus("Error: " + ((r && (r.message || r.error_description)) || String(r)) + " — tell the site owner this text", true);
  });

  /* ---------------- constants & utils ---------------- */
  var MUSIC_FORMATS = ["CD","Vinyl","Cassette","Digital","Other"];
  var MUSIC_GENRE_SUGGESTIONS = ["Rock","Pop","Hip-Hop","Jazz","Classical","Country","Folk","Electronic","R&B","Metal","Punk","Blues","Reggae","Soundtrack","Children's","Holiday","Comedy","Other"];
  var SPINE_COLORS = ["#C98A4B","#8A5A8E","#4B7A6D","#A85454","#5A7AB0","#B08A3C","#7A6AA8","#4B8A9E"];
  var DISC_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.4"/><circle cx="12" cy="12" r="2.2" stroke="currentColor" stroke-width="1.4"/><path d="M12 3.5a8.5 8.5 0 016.8 3.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>';

  function looksLikeDiscogsId(s) { return /^\d+$/.test(String(s || "")); }

  function albumCoverUrl(album) {
    if (!album) return null;
    if (album.cover) return album.cover;
    // albums added before the Discogs switch only have a MusicBrainz id —
    // their covers still resolve through Cover Art Archive
    if (album.mbid && !looksLikeDiscogsId(album.mbid)) {
      return "https://coverartarchive.org/release/" + encodeURIComponent(album.mbid) + "/front-250";
    }
    return null;
  }

  /* Self-healing: albums that came from Discogs but predate the cover
     column have an id but no stored URL. Fetch each missing cover once
     (through the proxy, so it works on filtered networks), then save it
     permanently so it never costs another request. */
  var coversHealing = false;
  async function ensureCovers() {
    if (!db || usingLocalFallback || viewingUserId || coversHealing) return;
    var need = albums.filter(function (a) {
      return !a.cover && a.mbid && looksLikeDiscogsId(a.mbid);
    }).slice(0, 10);
    if (!need.length) return;
    coversHealing = true;
    for (var i = 0; i < need.length; i++) {
      try {
        var rel = await fetchDiscogs("/releases/" + need[i].mbid);
        var img = (rel.images && rel.images.length && (rel.images[0].uri || rel.images[0].resource_url)) || "";
        if (img) {
          need[i].cover = img;
          // quiet persist: no toast, no local-only fallback noise
          upsertLocalAlbum(need[i]);
          saveLocalFallback();
          if (!usingLocalFallback) {
            await db.from(SUPABASE_ALBUMS_TABLE).upsert({
              id: need[i].id, title: need[i].title, artist: need[i].artist,
              format: need[i].format || null, year: need[i].year || null,
              genre: need[i].genre || null, tracks: (need[i].tracks || []).join("\n"),
              mbid: need[i].mbid || null, cover: img,
              added_at: need[i].addedAt, user_id: currentUser ? currentUser.id : null
            }, { onConflict: "id" });
          }
          renderAll();
        }
      } catch (e) { /* rate-limited or offline — retries next visit */ }
    }
    coversHealing = false;
  }
  function hashStr(s) {
    var h = 0;
    for (var i = 0; i < s.length; i++) { h = ((h << 5) - h) + s.charCodeAt(i); h |= 0; }
    return Math.abs(h);
  }
  function spineColor(genre) {
    if (!genre) return SPINE_COLORS[0];
    return SPINE_COLORS[hashStr(genre.toLowerCase()) % SPINE_COLORS.length];
  }
  function escapeHtml(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function uid() {
    return (crypto.randomUUID ? crypto.randomUUID() : "a-" + Date.now() + "-" + Math.random().toString(16).slice(2));
  }
  function showToast(msg) {
    var t = document.getElementById("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(showToast._h);
    showToast._h = setTimeout(function () { t.classList.remove("show"); }, 2400);
  }
  function fetchJson(url, ms) {
    return fetch(url, { signal: AbortSignal.timeout(ms || 12000) }).then(function (res) {
      if (!res.ok) throw new Error("http " + res.status);
      return res.json();
    });
  }
  function fetchDiscogs(path, ms) {
    if (DISCOGS_PROXY) {
      // proxy mode: server holds the token; only /database/search and
      // /releases/* are allowed through. Supabase verifies JWT on edge
      // functions by default, so we send the project's anon key (which is
      // already public in this file — it's meant for browsers).
      return fetch(DISCOGS_PROXY + "?path=" + encodeURIComponent(path), {
        headers: { Authorization: "Bearer " + SUPABASE_ANON_KEY },
        signal: AbortSignal.timeout(ms || 15000)
      }).then(function (res) {
        if (!res.ok) throw new Error("proxy http " + res.status);
        return res.json();
      });
    }
    var headers = { "User-Agent": "FamilyCatalog/1.0" };
    if (DISCOGS_TOKEN) headers["Authorization"] = "Discogs token=" + DISCOGS_TOKEN;
    return fetch(DISCOGS_API + path, {
      headers: headers,
      signal: AbortSignal.timeout(ms || 15000)
    }).then(function (res) {
      if (res.status === 401) throw new Error("discogs token missing or invalid");
      if (!res.ok) throw new Error("http " + res.status);
      return res.json();
    });
  }
  function discogsConfigured() {
    return !!(DISCOGS_PROXY || DISCOGS_TOKEN);
  }

  /* ---------------- state ---------------- */
  var albums = [];
  var usingLocalFallback = false;
  var db = null;
  var currentEditAlbumId = null;
  /* Manager account: can view any user's shelf and send messages to
     everyone or specific accounts. Enforced server-side too (see the
     is_manager() policy in the setup SQL). */
  var MANAGER_USERNAME = "nolanwsenter";

  var anonLocalKey = "catalog-albums-local-anon-v1";
  var managerUsers = [];    // [{user_id, username}] — accounts seen in albums
  var viewingUserId = null; // manager: whose shelf is on screen (null = own)
  var musicView = "collection"; // "collection" | "wishlist"
  var managerEditing = false; // manager: editing another user's shelf?
  var currentUser = null;
  // Each account gets its OWN browser stash. Without this, two people using
  // the same device/browser would leak albums into each other's shelves via
  // the local merge. Logged-out use gets a separate anonymous stash.
  function localKey() {
    return currentUser ? "catalog-albums-local-" + currentUser.id + "-v1" : anonLocalKey;
  }
  var albumsChannel = null;

  /* ---------------- discogs config ----------------
     Discogs' database search requires a personal access token (browser
     apps can't do their OAuth flow without a server). Getting one is free
     and takes ~3 minutes:
       1. Log in at discogs.com
       2. Go to discogs.com/settings/developers
       3. Click "Generate token"
       4. Paste it between the quotes below
     One token serves the whole family app. Without it, album lookup is
     disabled (manual entry still works). */
  /* Two ways to reach Discogs:
     (A) PROXY (recommended for a public app): one token lives on the
         server, everyone shares it. Deploy the edge function described
         in the README notes, paste its URL below.
     (B) DIRECT: each user pastes their own token. Only sensible for
         personal use. */
  var DISCOGS_PROXY = "https://wgyrpvrzafubezcxqrzy.supabase.co/functions/v1/discogs-proxy";
  var DISCOGS_TOKEN = "";
  var DISCOGS_API = "https://api.discogs.com";

  var SUPABASE_URL = "https://wgyrpvrzafubezcxqrzy.supabase.co";
  var SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndneXJwdnJ6YWZ1YmV6Y3hxcnp5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTAxODI2NjYsImV4cCI6MjEwNTc1ODY2Nn0.rGn52ohlPcbKKoiRU3vsd1IrPeE5id6eriDD_JR8jco";
  var SUPABASE_ALBUMS_TABLE = "albums";

  function emailToUsername(email, metaUsername) {
    if (metaUsername) return metaUsername;
    return String(email || "").split("@")[0];
  }
  function loadSupabaseClient() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve(window.supabase);
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error("Timed out loading the account library."));
      }, 8000);
      var s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js";
      s.onload = function () {
        if (settled) return;
        settled = true; clearTimeout(timer);
        resolve(window.supabase || null);
      };
      s.onerror = function () {
        if (settled) return;
        settled = true; clearTimeout(timer);
        reject(new Error("The account library failed to load."));
      };
      document.head.appendChild(s);
    });
  }
  async function connectSupabase() {
    var supa = await loadSupabaseClient();
    if (!supa || !supa.createClient) throw new Error("Account library loaded but createClient is missing.");
    db = supa.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: {
        fetch: function (url, options) {
          return fetch(url, Object.assign({}, options, { signal: AbortSignal.timeout(15000) }));
        }
      }
    });
  }

  /* ---------------- local storage ---------------- */
  function loadLocalFallback() {
    try {
      var raw = localStorage.getItem(localKey());
      albums = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(albums)) albums = [];
    } catch (e) { albums = []; }
    renderAll();
  }
  function saveLocalFallback() {
    try { localStorage.setItem(localKey(), JSON.stringify(albums)); } catch (e) {}
  }
  function upsertLocalAlbum(album) {
    var idx = albums.findIndex(function (a) { return a.id === album.id; });
    if (idx >= 0) albums[idx] = album; else albums.push(album);
  }
  function removeLocalAlbum(id) { albums = albums.filter(function (a) { return a.id !== id; }); }

  function setSyncNote(text) { document.getElementById("syncNote").textContent = text; }

  function applyRemoteAlbumRows(rows, keepLocalIds, saveLocally) {
    if (!Array.isArray(rows)) return; // never blank the shelf on a bad payload
    if (saveLocally === undefined) saveLocally = true;
    var cloudIds = {};
    albums = rows.map(function (r) {
      cloudIds[String(r.id)] = true;
      return {
        id: String(r.id), title: r.title || "", artist: r.artist || "",
        format: r.format || "", year: r.year || null, genre: r.genre || "",
        tracks: String(r.tracks || "").split("\n").map(function (t) { return t.trim(); }).filter(Boolean),
        mbid: r.mbid || "",
        cover: r.cover || "",
        username: r.username || "",
        wishlist: !!r.wishlist,
        addedAt: r.added_at || r.addedAt || new Date().toISOString()
      };
    });
    // keep albums that only exist in this browser so nothing ever disappears
    if (keepLocalIds && keepLocalIds.length) {
      keepLocalIds.forEach(function (a) { if (!cloudIds[a.id]) albums.push(a); });
    }
    if (saveLocally) saveLocalFallback();
    renderAll();
  }

  async function loadAlbumsForUser(userId) {
    if (albumsChannel) { try { db.removeChannel(albumsChannel); } catch (e) {} albumsChannel = null; }
    async function fetchAlbums() {
      return db.from(SUPABASE_ALBUMS_TABLE).select("*").eq("user_id", userId).order("added_at", { ascending: true });
    }
    // Whatever happens below, this page never ends up blank: local copies
    // render immediately, and a failed cloud fetch degrades to a note.
    try {
      renderAll();
    } catch (e) {}
    var localOnly = albums.filter(function (a) {
      return !a.ownerId || !currentUser || a.ownerId === currentUser.id;
    });
    var res;
    try {
      res = await fetchAlbums();
    } catch (netErr) {
      res = { error: { message: String((netErr && netErr.message) || "network") } };
    }
    if (res.error && (/schema|Failed to fetch|network|timeout/i.test(res.error.message || ""))) {
      await new Promise(function (r) { setTimeout(r, 2000); });
      try {
        res = await fetchAlbums();
      } catch (netErr2) {
        res = { error: { message: String((netErr2 && netErr2.message) || "network") } };
      }
    }
    if (res.error) {
      usingLocalFallback = true;
      console.warn("The Catalog: albums sync unavailable (" + (res.error.message || "unknown") + ") — keeping browser copies.");
      setSyncNote("Saved to this browser (cloud sync unavailable for albums — check the 'albums' table exists in Supabase).");
      saveLocalFallback();
      renderAll();
      return;
    }
    usingLocalFallback = false;
    setSyncNote("Your music shelf, saved and synced to Supabase.");
    ensureCovers();
    applyRemoteAlbumRows(res.data || [], localOnly);
    albumsChannel = db.channel("catalog-albums-changes-" + userId)
      .on("postgres_changes", { event: "*", schema: "public", table: SUPABASE_ALBUMS_TABLE, filter: "user_id=eq." + userId },
        function () {
          fetchAlbums().then(function (r2) {
            if (!r2.error) applyRemoteAlbumRows(r2.data || [], localSnapshot());
          }).catch(function () {});
        })
      .subscribe();
  }

  // small helper: current in-memory list, used to preserve browser-only
  // albums when a realtime refresh partially fails
  function localSnapshot() {
    return albums.slice();
  }

  async function persistAlbum(album) {
    if (viewingUserId && !managerEditing) { showToast("Read-only — hit \"Edit this shelf\" in the manager bar first."); return; }
    upsertLocalAlbum(album);
    saveLocalFallback();
    renderAll();
    if (usingLocalFallback || !db) return;
    var row = {
      id: album.id, title: album.title, artist: album.artist,
      format: album.format || null, year: album.year || null,
      genre: album.genre || null, tracks: (album.tracks || []).join("\n"),
      mbid: album.mbid || null,
      cover: album.cover || null,
      username: currentUser ? currentUser.username : (album.username || null),
      wishlist: !!album.wishlist,
      added_at: album.addedAt,
      user_id: viewingUserId && managerEditing ? viewingUserId : (currentUser ? currentUser.id : null)
    };
    var res;
    try {
      res = await db.from(SUPABASE_ALBUMS_TABLE).upsert(row, { onConflict: "id" });
    } catch (e) {
      res = { error: { message: String((e && e.message) || e) } };
    }
    if (res.error) {
      console.warn("The Catalog: album sync failed:", res.error, "row:", row);
      setSyncNote("Album sync failed: " + (res.error.message || "unknown") + " — saved to this browser meanwhile.");
    }
  }

  async function deleteAlbumById(id) {
    if (viewingUserId && !managerEditing) { showToast("Read-only — hit \"Edit this shelf\" in the manager bar first."); return; }
    removeLocalAlbum(id);
    saveLocalFallback();
    renderAll();
    if (usingLocalFallback || !db) return;
    var delQuery = db.from(SUPABASE_ALBUMS_TABLE).delete().eq("id", id);
    var scopeId = viewingUserId && managerEditing ? viewingUserId : (currentUser ? currentUser.id : null);
    if (scopeId) delQuery = delQuery.eq("user_id", scopeId);
    await delQuery;
  }

  /* ---------------- rendering ---------------- */
  function populateFormatFilter() {
    var sel = document.getElementById("formatFilter");
    sel.innerHTML = '<option value="">All formats</option>' + MUSIC_FORMATS.map(function (f) {
      return '<option value="' + f + '">' + f + "</option>";
    }).join("");
  }

  function matchesAlbumFilters(album, query, format) {
    if (format && album.format !== format) return false;
    if (!query) return true;
    var q = query.toLowerCase();
    var hay = [album.title, album.artist, album.genre, album.format, (album.tracks || []).join(" ")];
    return hay.some(function (f) { return f && f.toLowerCase().indexOf(q) !== -1; });
  }


  /* Cover images on filtered networks often start loading then get their
     connection reset (load-then-disappear). Retry a few times before
     giving up on the placeholder icon. */

  /* ---------------- manager mode ---------------- */

  function buildMusicSubtabs() {
    if (document.getElementById("musicSubtabs")) return;
    var bar = document.createElement("div");
    bar.id = "musicSubtabs";
    bar.className = "music-subtabs";
    bar.setAttribute("role", "tablist");
    bar.innerHTML =
      '<button type="button" class="music-subtab active" data-view="collection" role="tab">Collection</button>' +
      '<button type="button" class="music-subtab" data-view="wishlist" role="tab">Wishlist</button>';
    var searchRow = document.querySelector(".search-row");
    searchRow.parentNode.insertBefore(bar, searchRow);
    Array.prototype.forEach.call(bar.querySelectorAll(".music-subtab"), function (b) {
      b.addEventListener("click", function () { setMusicView(b.getAttribute("data-view")); });
    });
  }

  function setMusicView(view) {
    musicView = view === "wishlist" ? "wishlist" : "collection";
    try { localStorage.setItem("catalog-music-view", musicView); } catch (e) {}
    Array.prototype.forEach.call(document.querySelectorAll(".music-subtab"), function (b) {
      var on = b.getAttribute("data-view") === musicView;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on);
    });
    renderAll();
  }

  function formatShort(f) {
    if (!f) return "—";
    if (f === "Vinyl") return "VINYL";
    if (f === "Cassette") return "TAPE";
    if (f === "Digital") return "DIGITAL";
    return f.toUpperCase();
  }

  /* Cover images on filtered networks often start loading then get their
     connection reset (load-then-disappear). Retry a few times before
     giving up on the placeholder icon. */
  var DISCOGS_IMG_HOSTS = /^https:\/\/(i\.discogs\.com|s\.pixogs\.com|api\.discogs\.com)\//;
  function proxiedCoverUrl(u) {
    if (!DISCOGS_PROXY || !DISCOGS_IMG_HOSTS.test(u)) return null;
    return DISCOGS_PROXY + "?img=" + encodeURIComponent(u);
  }

  function armCoverImages(root) {
    Array.prototype.forEach.call(root.querySelectorAll(".cover-img"), function (img) {
      if (img._armed) return;
      img._armed = true;
      var tries = 0;
      img.addEventListener("error", function () {
        tries++;
        var base = img.src.split("#")[0];
        // first failure on a discogs host: reroute through the proxy
        // (school networks often block i.discogs.com outright; the proxy
        // domain is already allowed because the whole site depends on it)
        if (tries === 1) {
          var p = proxiedCoverUrl(base);
          if (p) { img.src = p; return; }
        }
        if (tries < 4 && base) {
          setTimeout(function () {
            img.src = base + "#retry" + tries;
          }, 900 * tries);
        } else {
          img.style.display = "none";
        }
      });
    });
  }

  function renderAll() {
    populateFormatFilter();
    renderAlbums();
  }

  function inCurrentView(a) {
    return musicView === "wishlist" ? !!a.wishlist : !a.wishlist;
  }

  function renderAlbums() {
    var query = document.getElementById("searchInput").value.trim();
    var format = document.getElementById("formatFilter").value;
    var pool = albums.filter(inCurrentView);
    var filtered = pool.filter(function (a) { return matchesAlbumFilters(a, query, format); });
    filtered.sort(function (a, b) { return (a.title || "").localeCompare(b.title || ""); });

    var grid = document.getElementById("grid");
    var countEl = document.getElementById("shelfCount");

    if (pool.length === 0) {
      countEl.textContent = "";
      grid.innerHTML = musicView === "wishlist"
        ? '<div class="empty-state"><h3>Your wishlist is empty</h3><p>Add albums you want — tick "On my wishlist" when creating one.</p></div>'
        : '<div class="empty-state"><h3>No albums yet</h3><p>Add your first CD or record — track lists included — to start the music shelf.</p></div>';
      return;
    }
    if (filtered.length === 0) {
      countEl.textContent = pool.length + (pool.length === 1 ? " album" : " albums") + (musicView === "wishlist" ? " on the wishlist" : " in the collection");
      grid.innerHTML = '<div class="empty-state"><h3>No matches</h3><p>Try a different search — song titles count too.</p></div>';
      return;
    }
    countEl.textContent = filtered.length + " of " + pool.length + (pool.length === 1 ? " album" : " albums") + (musicView === "wishlist" ? " on the wishlist" : " in the collection") + " shown";

    grid.innerHTML = filtered.map(function (a, i) {
      var color = spineColor(a.genre || a.format);
      var cover = albumCoverUrl(a);
      return (
        '<article class="card" data-id="' + a.id + '" tabindex="0" role="button" aria-label="View ' + escapeHtml(a.title || "Untitled") + '" style="--spine:' + color + '; animation-delay:' + Math.min(i * 0.03, 0.4) + 's">' +
          '<div class="card-cover album-cover">' +
            '<div class="cover-fallback">' + DISC_ICON_SVG + '</div>' +
            (cover ? '<img class="cover-img" src="' + cover + '" alt="" loading="lazy">' : '') +
            '<div class="card-tab mono">' + escapeHtml(a.wishlist ? "WISHLIST" : formatShort(a.format)) + "</div>" +
            '<div class="card-actions">' +
              '<button class="icon-btn edit-btn" data-id="' + a.id + '" aria-label="Edit ' + escapeHtml(a.title) + '"><svg viewBox="0 0 20 20" fill="none"><path d="M13.5 3.5l3 3-9 9-3.6.6.6-3.6 9-9z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg></button>' +
              '<button class="icon-btn del-btn" data-id="' + a.id + '" aria-label="Remove ' + escapeHtml(a.title) + '"><svg viewBox="0 0 20 20" fill="none"><path d="M4 6h12M8 6V4.5h4V6M6 6l.7 9.5A1 1 0 007.7 16.5h4.6a1 1 0 001-1L14 6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
            "</div>" +
          "</div>" +
          '<div class="card-body">' +
            "<h3>" + escapeHtml(a.title || "Untitled") + "</h3>" +
            '<p class="author">' + escapeHtml(a.artist || "Unknown artist") + "</p>" +
            '<div class="meta-row"><span class="genre-tag">' + escapeHtml(a.genre || a.format || "Unfiled") + "</span>" +
            (a.year ? '<span class="mono view-isbn">' + escapeHtml(String(a.year)) + "</span>" : "") + "</div>" +
          "</div>" +
        "</article>"
      );
    }).join("");

    armCoverImages(grid);

    Array.prototype.forEach.call(grid.querySelectorAll(".edit-btn"), function (btn) {
      btn.addEventListener("click", function (e) { e.stopPropagation(); openAlbumEditForm(btn.getAttribute("data-id")); });
    });
    Array.prototype.forEach.call(grid.querySelectorAll(".del-btn"), function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var a = albums.find(function (x) { return x.id === btn.getAttribute("data-id"); });
        if (a && confirm('Remove "' + a.title + '" from the music shelf?')) {
          deleteAlbumById(a.id);
          showToast("Removed from the collection.");
        }
      });
    });
    Array.prototype.forEach.call(grid.querySelectorAll(".card"), function (card) {
      card.addEventListener("click", function (e) {
        if (e.target.closest(".icon-btn")) return;
        renderAlbumInfoModal(card.getAttribute("data-id"));
      });
      card.addEventListener("keydown", function (e) {
        if ((e.key === "Enter" || e.key === " ") && !e.target.closest(".icon-btn")) {
          e.preventDefault();
          renderAlbumInfoModal(card.getAttribute("data-id"));
        }
      });
    });
  }

  function renderAlbumInfoModal(id) {
    var a = albums.find(function (x) { return x.id === id; });
    if (!a) return;
    var color = spineColor(a.genre || a.format);
    var cover = albumCoverUrl(a);
    var added = a.addedAt ? new Date(a.addedAt) : null;
    var addedStr = (added && !isNaN(added.getTime())) ? added.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : "";
    var tracksHtml;
    if (a.tracks && a.tracks.length) {
      tracksHtml = '<p class="view-added" style="margin-bottom:0.3rem;">Songs on this ' + escapeHtml((a.format || "album").toLowerCase()) + ":</p>" +
        '<ol class="track-list">' + a.tracks.map(function (t) { return "<li>" + escapeHtml(t) + "</li>"; }).join("") + "</ol>";
    } else {
      tracksHtml = '<p class="view-added">No track list saved for this one yet.</p>';
    }

    openModal(
      '<div class="view-book" style="--spine:' + color + '">' +
        '<div class="view-cover album-cover">' +
          '<div class="cover-fallback">' + DISC_ICON_SVG + '</div>' +
          (cover ? '<img class="cover-img" src="' + cover + '" alt="">' : '') +
        "</div>" +
        '<div class="view-info">' +
          '<h2 id="modalTitle">' + escapeHtml(a.title || "Untitled") + "</h2>" +
          '<p class="view-author">' + escapeHtml(a.artist || "Unknown artist") + "</p>" +
          '<div class="view-meta-row">' +
            '<span class="genre-tag">' + escapeHtml(a.format || "Unfiled") + "</span>" +
            (a.genre ? '<span class="genre-tag">' + escapeHtml(a.genre) + "</span>" : "") +
            (a.year ? '<span class="mono view-isbn">' + escapeHtml(String(a.year)) + "</span>" : "") +
          "</div>" +
          tracksHtml +
          (addedStr ? '<p class="view-added">Added ' + addedStr + "</p>" : "") +
          '<p class="view-added discogs-link-row"><a class="discogs-link" href="' + escapeHtml(discogsReleaseUrl(a) || "https://www.discogs.com/search/") + '" target="_blank" rel="noopener">Check on Discogs ↗</a></p>' +
          '<div class="form-actions">' +
            (a.wishlist ? '<button type="button" class="btn btn-primary" id="viewGotBtn">Got it — move to my collection</button>' : "") +
            '<button type="button" class="btn btn-danger" id="viewDeleteBtn">Remove</button>' +
            '<button type="button" class="btn btn-ghost" id="viewCloseBtn">Close</button>' +
            '<button type="button" class="btn btn-ghost" id="viewEditBtn">Edit</button>' +
          "</div>" +
        "</div>" +
      "</div>"
    );
    armCoverImages(document.getElementById("modalBody"));
    document.getElementById("viewCloseBtn").addEventListener("click", closeModal);
    document.getElementById("viewEditBtn").addEventListener("click", function () { openAlbumEditForm(a.id); });
    var gotBtn = document.getElementById("viewGotBtn");
    if (gotBtn) {
      gotBtn.addEventListener("click", function () {
        a.wishlist = false;
        persistAlbum(a);
        showToast('"' + a.title + '" moved to your collection.');
        closeModal();
      });
    }
    document.getElementById("viewDeleteBtn").addEventListener("click", function () {
      if (confirm('Remove "' + a.title + '" from the music shelf?')) {
        deleteAlbumById(a.id);
        showToast("Removed from the collection.");
        closeModal();
      }
    });
  }


  /* One-time email catch-up: accounts created before the signup form had
     an email field get asked once. Saved through the account-email edge
     function (service role), since users can't edit auth metadata directly. */
  var EMAIL_FN = "https://wgyrpvrzafubezcxqrzy.supabase.co/functions/v1/account-email";

  function maybePromptEmail() {
    if (!currentUser) return;
    var meta = currentUser.meta || {};
    if (meta.email) return;
    openModal(
      '<h2 id="modalTitle">Add your email</h2>' +
      '<p class="modal-sub">So the site can reach you with catalog updates. Never shared, never verified — just saved to your account.</p>' +
      '<div class="field"><label for="emailCatchup">Email</label><input id="emailCatchup" type="email" placeholder="you@example.com"></div>' +
      '<div class="form-actions">' +
        '<button class="btn btn-ghost" id="emailLater" type="button">Not now</button>' +
        '<button class="btn btn-primary" id="emailSave" type="button">Save</button>' +
      "</div>"
    );
    document.getElementById("emailLater").addEventListener("click", closeModal);
    document.getElementById("emailSave").addEventListener("click", async function () {
      var v = document.getElementById("emailCatchup").value.trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) { showToast("That doesn't look like an email address."); return; }
      this.disabled = true;
      try {
        var res = await fetch(EMAIL_FN, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + SUPABASE_ANON_KEY },
          body: JSON.stringify({ email: v })
        });
        if (!res.ok) throw new Error("http " + res.status);
        currentUser.meta = currentUser.meta || {};
        currentUser.meta.email = v;
        showToast("Email saved to your account.");
        closeModal();
      } catch (e) {
        this.disabled = false;
        showToast("Couldn't save — the email service isn't deployed yet.");
      }
    });
  }

  function isManager() {
    return !!(currentUser && currentUser.username === MANAGER_USERNAME);
  }

  async function managerLoadUsers() {
    // accounts that appear in the albums table (server allows this for
    // managers only — see the "manager read all albums" policy)
    try {
      var r = await db.from(SUPABASE_ALBUMS_TABLE).select("user_id, username").limit(1000);
      var r2 = await db.from("books").select("user_id, username").limit(1000);
      if (r.error) {
        console.warn("The Catalog: manager user list failed:", r.error.message, "\nSetup SQL (run in Supabase SQL editor):\n" + managerSetupSql());
        return;
      }
      var seen = {};
      managerUsers = (r.data || []).concat((r2 && r2.data) || []).filter(function (row) {
        if (!row.user_id || seen[row.user_id]) return false;
        seen[row.user_id] = true;
        return true;
      }).map(function (row) {
        // username column only exists for albums saved after 2.4.0 — fall
        // back to a short id slice so the picker is still usable, then run
        // the backfill SQL to restore real names
        return { user_id: row.user_id, username: row.username || ("user " + String(row.user_id).slice(0, 8)) };
      }).sort(function (a, b) { return a.username.localeCompare(b.username); });
    } catch (e) {}
  }

  function managerSetupSql() {
    return "create or replace function public.is_manager() returns boolean language sql stable as $$ select split_part(auth.jwt() ->> 'email', '@', 1) = 'nolanwsenter'; $$;\n" +
      "drop policy if exists \"manager read all albums\" on public.albums;\n" +
      "create policy \"manager read all albums\" on public.albums for select using (public.is_manager());\n" +
      "alter table public.albums add column if not exists username text;\n" +
      "update public.albums a set username = split_part(u.email, '@', 1) from auth.users u where a.user_id = u.id and coalesce(a.username, '') = '';\n" +
      "alter table public.messages enable row level security;\n" +
      "drop policy if exists \"manager insert messages\" on public.messages;\n" +
      "create policy \"manager insert messages\" on public.messages for insert with check (public.is_manager());\n" +
      "drop policy if exists \"read messages\" on public.messages;\n" +
      "create policy \"read messages\" on public.messages for select using (to_user = auth.uid() or to_user is null or public.is_manager());\n" +
      "grant select, insert on public.messages to anon, authenticated;";
  }

  async function managerViewShelf(userId) {
    viewingUserId = userId;
    setSyncNote("Viewing another account's shelf (manager mode) — changes here are not saved locally.");
    try {
      var r = await db.from(SUPABASE_ALBUMS_TABLE).select("*").eq("user_id", userId).order("added_at", { ascending: true });
      if (r.error) {
        setSyncNote("Couldn't load that shelf — the manager policy may be missing (run the setup SQL).");
        return;
      }
      applyRemoteAlbumRows(r.data || [], [], false);
    } catch (e) {
      setSyncNote("Couldn't reach the database while loading that shelf.");
    }
  }

  function buildManagerBar() {
    if (!isManager() || document.getElementById("managerBar")) return;
    var bar = document.createElement("div");
    bar.id = "managerBar";
    bar.className = "manager-bar";
    var opts = '<option value="">My shelf</option>';
    managerUsers.forEach(function (u) {
      opts += '<option value="' + escapeHtml(u.user_id) + '">' + escapeHtml(u.username) + "</option>";
    });
    bar.innerHTML =
      '<span class="mono manager-label">MANAGER</span>' +
      '<select id="mgrUserSel" aria-label="View a user shelf">' + opts + "</select>" +
      '<button class="btn btn-ghost" id="mgrEditBtn" hidden>Edit this shelf</button>' +
      '<button class="btn btn-ghost" id="mgrMessagesBtn">Send banner</button>';
    var searchRow = document.querySelector(".search-row");
    searchRow.parentNode.insertBefore(bar, searchRow.nextSibling);
    document.getElementById("mgrEditBtn").addEventListener("click", function () {
      managerEditing = !managerEditing;
      this.textContent = managerEditing ? "Stop editing" : "Edit this shelf";
      this.classList.toggle("btn-primary", managerEditing);
      this.classList.toggle("btn-ghost", !managerEditing);
      setSyncNote(managerEditing
        ? "Editing another account's shelf (manager mode) — saves go to their collection."
        : "Viewing another account's shelf (manager mode) — read-only.");
    });
    document.getElementById("mgrUserSel").addEventListener("change", function () {
      var v = this.value;
      managerEditing = false;
      var eb = document.getElementById("mgrEditBtn");
      if (eb) {
        eb.hidden = !v;
        eb.textContent = "Edit this shelf";
        eb.classList.remove("btn-primary");
        eb.classList.add("btn-ghost");
      }
      if (!v) {
        viewingUserId = null;
        loadLocalFallback();
        loadAlbumsForUser(currentUser.id);
      } else {
        managerViewShelf(v);
      }
    });
    document.getElementById("mgrMessagesBtn").addEventListener("click", openComposeModal);
  }

  /* ---------------- send a banner ---------------- */
  function fallbackCopy(text, btn) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); btn.textContent = "Copied!"; } catch (e) { btn.textContent = "Select + Ctrl-C"; }
    setTimeout(function () { btn.textContent = "Copy SQL"; }, 2000);
    ta.remove();
  }

  function openComposeModal() {
    openModal(
      '<h2 id="modalTitle">Send a banner</h2>' +
      '<p class="modal-sub">Recipients see it as a banner the next time they load the site (or within a minute while it\'s open).</p>' +
      '<div class="field"><label for="msgTo">To</label>' +
        '<select id="msgTo"><option value="">Everyone (broadcast)</option>' +
        managerUsers.map(function (u) { return '<option value="' + escapeHtml(u.user_id) + '">' + escapeHtml(u.username) + "</option>"; }).join("") +
      "</select></div>" +
      '<div class="field"><label for="msgBody">Message</label><input id="msgBody" type="text" maxlength="300" placeholder="e.g. Catalog updated — new albums added!"></div>' +
      '<details class="email-sql"><summary>Email everyone instead (get the mailing list)</summary>' +
        '<p class="modal-sub" style="margin:0.5rem 0 0.4rem;">Run this in the Supabase SQL Editor. You get ONE cell with every email, comma-separated — click that cell, copy, and paste straight into the BCC field in Gmail:</p>' +
        '<div class="email-sql-row"><pre class="mono email-sql-pre" id="emailSqlPre">' + escapeHtml("select string_agg(coalesce(raw_user_meta_data->>'email',''), ', ') as emails\nfrom auth.users\nwhere coalesce(raw_user_meta_data->>'email','') <> '';") + '</pre>' +
        '<button class="btn btn-ghost email-copy" id="emailCopyBtn" type="button">Copy SQL</button></div>' +
      "</details>" +
      '<div class="form-actions">' +
        '<button class="btn btn-ghost" id="msgCancel" type="button">Cancel</button>' +
        '<button class="btn btn-primary" id="msgSend" type="button">Send banner</button>' +
      "</div>"
    );
    document.getElementById("msgCancel").addEventListener("click", closeModal);
    var copyBtn = document.getElementById("emailCopyBtn");
    if (copyBtn) {
      copyBtn.addEventListener("click", function () {
        var txt = document.getElementById("emailSqlPre").textContent;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).then(function () {
            copyBtn.textContent = "Copied!";
            setTimeout(function () { copyBtn.textContent = "Copy SQL"; }, 2000);
          }).catch(function () { fallbackCopy(txt, copyBtn); });
        } else {
          fallbackCopy(txt, copyBtn);
        }
      });
    }
    document.getElementById("msgBody").focus();
    document.getElementById("msgSend").addEventListener("click", async function () {
      var body = document.getElementById("msgBody").value.trim();
      if (!body) return;
      this.disabled = true;
      var to = document.getElementById("msgTo").value || null;
      var res = await db.from("messages").insert({
        id: uid(), from_user: currentUser.id, from_username: currentUser.username,
        to_user: to, body: body
      });
      this.disabled = false;
      if (res.error) { showToast("Couldn't send — try again."); return; }
      showToast(to ? "Banner sent." : "Banner broadcast to everyone.");
      closeModal();
    });
  }

  /* ---------------- update banners ----------------
     When the page loads (even with an old, still-valid session) and a
     message arrived since this account was last online, a banner drops
     down. "Got it" marks everything up to now as seen. */
  var bannerTimer = null;

  function msgSeenKey() {
    return "catalog-msg-seen-" + (currentUser ? currentUser.id : "anon");
  }
  function getLastSeen() {
    try { return localStorage.getItem(msgSeenKey()); } catch (e) { return null; }
  }
  function setLastSeen(ts) {
    try { localStorage.setItem(msgSeenKey(), ts); } catch (e) {}
  }

  function showBanner(m, extraCount) {
    var old = document.getElementById("updateBanner");
    if (old) old.remove();
    var el = document.createElement("div");
    el.id = "updateBanner";
    el.className = "update-banner";
    el.setAttribute("role", "alert");
    el.innerHTML =
      '<div class="banner-text"><span class="mono banner-who">' + escapeHtml(m.from_username || "manager") + "</span>" +
      escapeHtml(m.body) +
      (extraCount > 0 ? '<span class="mono banner-more">+' + extraCount + " more</span>" : "") + "</div>" +
      '<button class="btn btn-primary banner-dismiss" type="button">Got it</button>';
    document.body.appendChild(el);
    el.querySelector(".banner-dismiss").addEventListener("click", function () {
      setLastSeen(m.created_at); // clears this and anything older
      el.remove();
    });
  }

  async function refreshBanners() {
    if (!currentUser || !db) return;
    var rows;
    try { rows = await fetchMessages(); } catch (e) {
      console.warn("The Catalog: banner check failed:", (e && e.message) || e);
      return;
    }
    if (!rows.length) return;
    var last = getLastSeen();
    if (last === null) {
      // first visit with this feature: baseline silently, no retroactive spam
      setLastSeen(rows[0].created_at);
      return;
    }
    var unseen = rows.filter(function (m) {
      if (m.from_user === currentUser.id) return false; // never banner your own
      return m.created_at > last;
    });
    if (unseen.length) showBanner(unseen[0], unseen.length - 1);
  }

  function startBannerPolling() {
    if (bannerTimer) clearInterval(bannerTimer);
    bannerTimer = setInterval(function () { refreshBanners(); }, 60000);
  }

  /* ---------------- modal shell ---------------- */
  var overlay = document.getElementById("overlay");
  var modalBody = document.getElementById("modalBody");
  function closeModal() {
    overlay.hidden = true;
    modalBody.innerHTML = "";
    currentEditAlbumId = null;
  }
  document.getElementById("modalClose").addEventListener("click", closeModal);
  overlay.addEventListener("click", function (e) { if (e.target === overlay) closeModal(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !overlay.hidden) closeModal(); });
  function openModal(html) {
    modalBody.innerHTML = html;
    overlay.hidden = false;
  }

  document.getElementById("openCreate").addEventListener("click", function () {
    currentEditAlbumId = null;
    renderAlbumOptionScreen();
  });
  document.getElementById("searchInput").addEventListener("input", renderAll);
  document.getElementById("formatFilter").addEventListener("change", renderAll);

  /* ---------------- add flow ---------------- */

  function discogsReleaseUrl(album) {
    if (!album) return null;
    if (album.mbid) return "https://www.discogs.com/release/" + encodeURIComponent(album.mbid);
    var parts = [];
    if (album.artist) parts.push(album.artist);
    if (album.title) parts.push(album.title);
    if (!parts.length) return null;
    return "https://www.discogs.com/search/?q=" + encodeURIComponent(parts.join(" - ")) + "&type=release";
  }

  function renderAlbumOptionScreen() {
    openModal(
      '<h2 id="modalTitle">Add an album</h2>' +
      '<p class="modal-sub">Choose how you\'d like to bring in the details.</p>' +
      '<div class="option-list">' +
        '<button class="option-tile" id="optScratch">' +
          '<span class="opt-icon"><svg viewBox="0 0 20 20" fill="none"><circle cx="10" cy="10" r="7" stroke="currentColor" stroke-width="1.4"/><circle cx="10" cy="10" r="1.8" stroke="currentColor" stroke-width="1.4"/></svg></span>' +
          '<span><strong>Enter it myself</strong><span>Type in the album, artist, and song list by hand.</span></span>' +
        "</button>" +
        '<button class="option-tile" id="optLookup">' +
          '<span class="opt-icon"><svg viewBox="0 0 20 20" fill="none"><circle cx="9" cy="9" r="5.5" stroke="currentColor" stroke-width="1.4"/><path d="M13.5 13.5L17 17" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></span>' +
          '&nbsp;<span><strong>Search by album, artist, or UPC</strong><span>Looked up live in Discogs — track list included.</span></span>' +
        "</button>" +
      "</div>"
    );
    document.getElementById("optScratch").addEventListener("click", function () { renderAlbumForm(null); });
    document.getElementById("optLookup").addEventListener("click", renderMusicLookupScreen);
  }

  function openAlbumEditForm(id) {
    var a = albums.find(function (x) { return x.id === id; });
    if (!a) return;
    currentEditAlbumId = id;
    renderAlbumForm(a);
  }

  function renderAlbumForm(prefill, opts) {
    opts = opts || {};
    var isEdit = !!(prefill && prefill.id);
    var title = prefill && prefill.title || "";
    var artist = prefill && prefill.artist || "";
    var format = prefill && prefill.format || "CD";
    var year = prefill && prefill.year || "";
    var genre = prefill && prefill.genre || "";
    var tracks = prefill && prefill.tracks ? prefill.tracks.join("\n") : "";

    openModal(
      (opts.backLabel ? '<button class="back-link" id="backBtn">‹ ' + escapeHtml(opts.backLabel) + "</button>" : "") +
      '<h2 id="modalTitle">' + (isEdit ? "Edit album" : opts.reviewMode ? "Check the details" : "Enter it myself") + "</h2>" +
      '<p class="modal-sub">' + (opts.reviewMode ? "Here's what turned up — fix anything that's off before saving." : "Fields marked with * are required. Put each song on its own line so you can search them later.") + "</p>" +
      (opts.note ? '<div class="lookup-note">' + opts.note + "</div>" : "") +
      '<form id="albumForm">' +
        '<div class="field"><label for="aTitle">Album title *</label><input id="aTitle" type="text" required value="' + escapeHtml(title) + '"></div>' +
        '<div class="field"><label for="aArtist">Artist *</label><input id="aArtist" type="text" required value="' + escapeHtml(artist) + '"></div>' +
        '<div class="field"><label for="aFormat">Format</label><select id="aFormat">' +
          MUSIC_FORMATS.map(function (f) { return '<option value="' + f + '"' + (f === format ? " selected" : "") + '>' + f + "</option>"; }).join("") +
        "</select></div>" +
        '<div class="field"><label for="aYear">Year</label><input id="aYear" type="number" min="1900" max="2100" value="' + escapeHtml(String(year)) + '" placeholder="e.g. 1977"></div>' +
        '<div class="field"><label for="aGenre">Genre</label><input id="aGenre" type="text" list="musicGenreOptions" value="' + escapeHtml(genre) + '" placeholder="e.g. Rock">' +
          '<datalist id="musicGenreOptions">' + MUSIC_GENRE_SUGGESTIONS.map(function (g) { return '<option value="' + g + '">'; }).join("") + "</datalist>" +
        "</div>" +
        '<div class="field"><label for="aTracks">Songs (one per line)</label><textarea id="aTracks" rows="8" placeholder="1. Song One&#10;2. Song Two&#10;3. Song Three">' + escapeHtml(tracks) + "</textarea></div>" +
        '<div class="field wish-field"><label class="wish-check"><input type="checkbox" id="aWishlist"' + ((prefill && prefill.wishlist) ? " checked" : "") + '> On my wishlist — I don\'t own this yet</label></div>' +
        '<div class="field"><label for="aCover">Cover image URL</label><input id="aCover" type="text" value="' + escapeHtml((prefill && prefill.cover) || "") + '" placeholder="https://… (auto-filled from Discogs; paste any image link)">' +
          '<div class="field-hint">Leave blank to use the record-icon placeholder.</div>' +
        "</div>" +
        '<div class="field-error" id="formError" style="display:none;"></div>' +
        '<div class="form-actions">' +
          (isEdit ? '<button type="button" class="btn btn-danger" id="deleteBtn">Remove</button>' : "") +
          '<button type="button" class="btn btn-ghost" id="cancelBtn">Cancel</button>' +
          '<button type="submit" class="btn btn-primary">' + (isEdit ? "Save changes" : "Add to collection") + "</button>" +
        "</div>" +
      "</form>"
    );

    if (opts.backLabel) {
      document.getElementById("backBtn").addEventListener("click", function () {
        if (opts.onBack) opts.onBack(); else renderAlbumOptionScreen();
      });
    }
    document.getElementById("cancelBtn").addEventListener("click", closeModal);
    if (isEdit) {
      document.getElementById("deleteBtn").addEventListener("click", function () {
        if (confirm('Remove "' + prefill.title + '" from the music shelf?')) {
          deleteAlbumById(prefill.id);
          showToast("Removed from the collection.");
          closeModal();
        }
      });
    }

    document.getElementById("albumForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var t = document.getElementById("aTitle").value.trim();
      var ar = document.getElementById("aArtist").value.trim();
      var f = document.getElementById("aFormat").value;
      var yr = parseInt(document.getElementById("aYear").value, 10) || null;
      var g = document.getElementById("aGenre").value.trim();
      var trackList = document.getElementById("aTracks").value.split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
      var coverUrl = document.getElementById("aCover").value.trim();
      var errEl = document.getElementById("formError");
      if (!t || !ar) {
        errEl.textContent = "Album title and artist are needed before this goes on the music shelf.";
        errEl.style.display = "block";
        return;
      }
      var album = {
        id: isEdit ? prefill.id : uid(),
        title: t, artist: ar, format: f, year: yr, genre: g,
        tracks: trackList,
        mbid: (prefill && prefill.mbid) || "",
        cover: coverUrl,
        wishlist: document.getElementById("aWishlist").checked,
        ownerId: (prefill && prefill.ownerId) || (currentUser ? currentUser.id : null),
        addedAt: (prefill && prefill.addedAt) || new Date().toISOString()
      };
      persistAlbum(album);
      showToast(isEdit ? "Changes saved." : '"' + t + '" added to the collection.');
      closeModal();
    });
  }

  /* ---------------- MusicBrainz lookup ---------------- */
  function renderMusicLookupScreen() {
    openModal(
      '<button class="back-link" id="backBtn">‹ Back</button>' +
      '<h2 id="modalTitle">Search by album, artist, or UPC</h2>' +
      '<p class="modal-sub">Looked up live in Discogs — album art, format, and the full track list come along for the ride.</p>' +
      '<div class="lookup-row">' +
        '<input id="lookupInput" type="text" placeholder="e.g. Rumours Fleetwood Mac, or a UPC barcode number">' +
        '<button class="btn btn-primary" id="lookupGo">Look up</button>' +
      "</div>" +
      '<p class="status-line" id="lookupStatus"></p>'
    );
    document.getElementById("backBtn").addEventListener("click", renderAlbumOptionScreen);
    var input = document.getElementById("lookupInput");
    input.focus();
    var go = document.getElementById("lookupGo");
    function run() {
      var q = input.value.trim();
      if (!q) return;
      runMusicLookup(q, "Search by album, artist, or UPC");
    }
    go.addEventListener("click", run);
    input.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); run(); } });
  }

  async function runMusicLookup(query, backLabel) {
    var statusEl = document.getElementById("lookupStatus");
    var go = document.getElementById("lookupGo");
    if (statusEl) statusEl.innerHTML = '<span class="spinner"></span> Searching Discogs…';
    if (go) go.disabled = true;

    if (!discogsConfigured()) {
      renderAlbumForm({}, {
        backLabel: backLabel, onBack: renderAlbumOptionScreen,
        note: "Album lookup isn't connected to Discogs yet — the site owner needs to deploy the lookup proxy (see the notes in music.js), or paste a token at the top of music.js for personal use. Until then, enter albums by hand below."
      });
      return;
    }

    var digits = query.replace(/[-\s]/g, "");
    var looksLikeUpc = /^\d{8,14}$/.test(digits);
    var searchQ = looksLikeUpc ? "barcode:" + digits : query;
    var scratchPrefill = looksLikeUpc ? {} : { title: query };

    function fmtFromDiscogs(formats) {
      var f = (formats && formats.length && formats[0].name || "").toLowerCase();
      if (f.indexOf("vinyl") !== -1) return "Vinyl";
      if (f.indexOf("cassette") !== -1) return "Cassette";
      if (f.indexOf("cd") !== -1 || f.indexOf("album") !== -1) return "CD";
      if (f.indexOf("file") !== -1 || f.indexOf("digital") !== -1) return "Digital";
      return "Other";
    }
    function releaseToCandidate(r) {
      var artist = (r.artists || []).map(function (a) { return a.name; }).filter(Boolean).join(", ");
      var img = (r.images && r.images.length && (r.images[0].uri || r.images[0].resource_url)) || "";
      return {
        mbid: String(r.id),
        title: r.title || "",
        artist: artist,
        year: r.year || null,
        format: fmtFromDiscogs(r.formats),
        trackCount: r.tracklist ? r.tracklist.length : 0,
        cover: img
      };
    }

    try {
      var data = await fetchDiscogs("/database/search?q=" + encodeURIComponent(searchQ) + "&type=release&per_page=5");
      var candidates = (data.results || []).map(releaseToCandidate).filter(function (c) { return c.title || c.artist; });

      if (candidates.length === 0) {
        renderAlbumForm(scratchPrefill, {
          backLabel: backLabel, onBack: renderAlbumOptionScreen,
          note: "Couldn't find that one in Discogs — no trouble, just fill in what you know below."
        });
      } else if (candidates.length === 1) {
        await renderAlbumReview(candidates[0], backLabel);
      } else {
        renderMusicCandidateScreen(candidates, query, backLabel);
      }
    } catch (e) {
      var raw = String((e && e.message) || "unknown");
      var note;
      if (DISCOGS_PROXY && /proxy http 4/i.test(raw)) {
        note = "The Discogs proxy isn't there yet (" + raw + "). In Supabase: Edge Functions → create a function named exactly discogs-proxy → paste in discogs-proxy.ts → add the DISCOGS_TOKEN secret → deploy.";
      } else if (/proxy http 500|token not configured/i.test(raw)) {
        note = "The proxy is deployed but its DISCOGS_TOKEN secret is missing or wrong — add it in the function's Secrets (discogs.com → Settings → Developers → Generate token).";
      } else if (DISCOGS_PROXY && /Failed to fetch|network|timeout/i.test(raw)) {
        note = "Your browser couldn't reach the proxy at all (" + raw + "). Either it isn't deployed yet, or this network is blocking it (school filters block unknown domains — try a phone hotspot to confirm).";
      } else if (/token/i.test(raw)) {
        note = "Discogs rejected the token — check the DISCOGS_TOKEN secret or the token at the top of music.js.";
      } else {
        note = "The lookup didn't go through (" + raw + ") — fill in the details by hand.";
      }
      renderAlbumForm({ title: scratchPrefill.title || "", artist: "", format: "CD", tracks: [] }, {
        backLabel: backLabel, onBack: renderAlbumOptionScreen, note: note
      });
    }
  }

  async function fetchMusicRelease(dgid) {
    var rel = await fetchDiscogs("/releases/" + encodeURIComponent(dgid));
    var tracks = (rel.tracklist || []).map(function (t) {
      return String(t.title || "").trim();
    }).filter(Boolean);
    var artist = (rel.artists || []).map(function (a) { return a.name; }).filter(Boolean).join(", ");
    var img = (rel.images && rel.images.length && (rel.images[0].uri || rel.images[0].resource_url)) || "";
    var f = ((rel.formats && rel.formats.length && rel.formats[0].name) || "").toLowerCase();
    var format = "Other";
    if (f.indexOf("vinyl") !== -1) format = "Vinyl";
    else if (f.indexOf("cassette") !== -1) format = "Cassette";
    else if (f.indexOf("cd") !== -1 || f.indexOf("album") !== -1) format = "CD";
    else if (f.indexOf("file") !== -1 || f.indexOf("digital") !== -1) format = "Digital";
    var genre = "";
    if (rel.genres && rel.genres.length) {
      genre = String(rel.genres[0]);
      genre = genre.charAt(0).toUpperCase() + genre.slice(1);
    } else if (rel.styles && rel.styles.length) {
      genre = String(rel.styles[0]);
      genre = genre.charAt(0).toUpperCase() + genre.slice(1);
    }
    return {
      mbid: String(rel.id),
      title: rel.title || "",
      artist: artist,
      year: rel.year || null,
      format: format,
      genre: genre,
      tracks: tracks,
      cover: img
    };
  }

  async function renderAlbumReview(candidate, backLabel) {
    var statusEl = document.getElementById("lookupStatus");
    if (statusEl) statusEl.innerHTML = '<span class="spinner"></span> Fetching the track list…';
    try {
      var full = await fetchMusicRelease(candidate.mbid);
      full.genre = full.genre || candidate.genre || "";
      if (!full.cover && candidate.cover) full.cover = candidate.cover;
      renderAlbumForm(full, {
        backLabel: backLabel, onBack: renderAlbumOptionScreen, reviewMode: true,
        note: "Filled in live from Discogs — give it a quick check before saving."
      });
    } catch (e) {
      renderAlbumForm({ title: candidate.title, artist: candidate.artist, format: candidate.format || "CD", year: candidate.year, genre: "", tracks: [], mbid: candidate.mbid }, {
        backLabel: backLabel, onBack: renderAlbumOptionScreen, reviewMode: true,
        note: "Found the album, but the track list didn't come through — add the songs below by hand."
      });
    }
  }

  function renderMusicCandidateScreen(candidates, query, backLabel) {
    openModal(
      '<button class="back-link" id="backBtn">‹ Back</button>' +
      '<h2 id="modalTitle">A few albums match "' + escapeHtml(query) + '"</h2>' +
      '<p class="modal-sub">Pick the one you mean — you\'ll get a chance to fix any details next.</p>' +
      '<div class="option-list">' +
        candidates.map(function (c, i) {
          return (
            '<button class="option-tile candidate-tile" data-idx="' + i + '">' +
              '<span class="opt-icon"><svg viewBox="0 0 20 20" fill="none"><circle cx="10" cy="10" r="7" stroke="currentColor" stroke-width="1.4"/><circle cx="10" cy="10" r="1.8" stroke="currentColor" stroke-width="1.4"/></svg></span>' +
              '<span><strong>' + escapeHtml(c.title || "Untitled") + '</strong><span>' +
                escapeHtml(c.artist || "Unknown artist") +
                (c.year ? " · " + c.year : "") +
                (c.format ? " · " + escapeHtml(c.format) : "") +
                (c.trackCount ? " · " + c.trackCount + " songs" : "") +
              "</span></span>" +
            "</button>"
          );
        }).join("") +
        '<button class="option-tile" id="noneMatch">' +
          '<span class="opt-icon"><svg viewBox="0 0 20 20" fill="none"><path d="M6 6l8 8M14 6l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span>' +
          '<span><strong>None of these</strong><span>Enter the details myself instead.</span></span>' +
        "</button>" +
      "</div>"
    );
    document.getElementById("backBtn").addEventListener("click", renderAlbumOptionScreen);
    document.getElementById("noneMatch").addEventListener("click", function () {
      renderAlbumForm({ title: query, tracks: [] }, { backLabel: backLabel, onBack: renderAlbumOptionScreen });
    });
    Array.prototype.forEach.call(document.querySelectorAll(".candidate-tile"), function (btn) {
      btn.addEventListener("click", function () {
        renderAlbumReview(candidates[Number(btn.getAttribute("data-idx"))], backLabel);
      });
    });
  }

  /* ---------------- session / boot ---------------- */
  function showApp(user) {
    currentUser = { id: user.id, username: emailToUsername(user.email, user.user_metadata && user.user_metadata.username) , meta: user.user_metadata || {} };
    var _delTs = user.user_metadata && user.user_metadata.deletion_requested_at;
    if (_delTs) { showDeletionGate(user, _delTs); return; }

    document.getElementById("whoami").textContent = currentUser.username;
    var logoutBtn = document.getElementById("logoutBtn");
    logoutBtn.hidden = false;
    document.getElementById("loginLink").hidden = true;
    // switch to this user's own browser stash (abandons any anon-session
    // albums, which live separately under the anon key)
    try { loadLocalFallback(); } catch (e) {}
    refreshBanners();
    startBannerPolling();
    setTimeout(maybePromptEmail, 1500);
    if (isManager()) {
      managerLoadUsers().then(function () {
        buildManagerBar();
        // re-label with usernames once the user list arrives
        var sel = document.getElementById("mgrUserSel");
        if (sel) {
          sel.innerHTML = '<option value="">My shelf</option>' + managerUsers.map(function (u) {
            return '<option value="' + escapeHtml(u.user_id) + '">' + escapeHtml(u.username) + "</option>";
          }).join("");
        }
      });
    }
    if (!logoutBtn._wired) {
      logoutBtn._wired = true;
      logoutBtn.addEventListener("click", async function () {
        if (db && db.auth) { try { await db.auth.signOut(); } catch (e) {} }
        window.location.href = "login.html";
      });
    }
    loadAlbumsForUser(currentUser.id);
  }

  async function getSessionWithRetries(tries) {
    for (var i = 0; i < tries; i++) {
      try {
        var r = await db.auth.getSession();
        var s = r && r.data && r.data.session;
        if (s && s.user) return s;
      } catch (e) {}
      if (i < tries - 1) await new Promise(function (res) { setTimeout(res, 1200); });
    }
    return null;
  }

  async function boot() {
    // Local-first: your albums appear instantly, even if the account
    // service or CDN is slow/blocked. Cloud sync upgrades in the background.
    setBootStatus("Loading your music shelf…");
    try { loadLocalFallback(); } catch (e) {}
    setSyncNote("Saved to this browser. Checking for your account…");
    try {
      await connectSupabase();
      var session = await getSessionWithRetries(3);
      if (session && session.user) {
        setBootStatus("");
        showApp(session.user);
        setTimeout(function () { ensureCovers(); }, 3000);
      } else {
        usingLocalFallback = true;
        setSyncNote('Saved to this browser only — log in to sync your music shelf.');
        document.getElementById("loginLink").hidden = false;
      }
    } catch (e) {
      usingLocalFallback = true;
      setSyncNote("Saved to this browser only (account service unreachable).");
      document.getElementById("loginLink").hidden = false;
      setBootStatus("Account service unreachable — showing this browser's saved albums. (" + ((e && e.message) || "unknown") + ")", true);
    }
    // last-resort guarantee: the shelf is ALWAYS rendered, no matter what
    try { renderAll(); } catch (e2) {
      setBootStatus("Couldn't display albums: " + ((e2 && e2.message) || e2), true);
    }
  }
  populateFormatFilter();
  buildMusicSubtabs();
  try { if (localStorage.getItem("catalog-music-view") === "wishlist") setMusicView("wishlist"); } catch (e) {}

  /* ============================================================
     Settings: theme, change password, delete account (24h grace)
     ============================================================ */
  var ACCOUNT_FN = "https://wgyrpvrzafubezcxqrzy.supabase.co/functions/v1/account-settings";

  function initTheme() {
    try {
      var t = localStorage.getItem("catalog-theme");
      if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
    } catch (e) {}
  }
  function setTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem("catalog-theme", t); } catch (e) {}
    showToast(t === "light" ? "Light mode on." : "Dark mode on.");
  }

  async function callAccountFn(action) {
    var s = (await db.auth.getSession()).data.session;
    if (!s) throw new Error("not signed in");
    var res = await fetch(ACCOUNT_FN, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + s.access_token },
      body: JSON.stringify({ action: action })
    });
    if (!res.ok) throw new Error("http " + res.status);
    return res.json();
  }

  function openSettingsModal() {
    var theme = "";
    try { theme = localStorage.getItem("catalog-theme") || ""; } catch (e) {}
    var acct = currentUser
      ? '<hr class="settings-hr">' +
        '<div class="field"><label for="pw1">New password</label><input id="pw1" type="password" autocomplete="new-password"></div>' +
        '<div class="field"><label for="pw2">Repeat new password</label><input id="pw2" type="password" autocomplete="new-password"></div>' +
        '<button class="btn btn-primary" id="pwSave" type="button">Change password</button>' +
        '<div class="danger-zone">' +
          '<p class="danger-note">Deleting schedules your account for permanent removal. You can recover it within 24 hours — after that, your books, albums and messages are erased for good.</p>' +
          '<button class="btn btn-danger" id="delStart" type="button">Delete my account…</button>' +
        "</div>" +
        '<button class="auth-skip" id="setLogout" type="button">Log out</button>'
      : '<p class="modal-sub">Log in to change your password or manage your account.</p>';
    openModal(
      '<h2 id="modalTitle">Settings</h2>' +
      '<div class="field"><label>Appearance</label>' +
        '<div class="theme-row">' +
          '<button class="btn btn-ghost theme-btn' + (theme === "light" ? " active" : "") + '" data-theme-set="light" type="button">Light</button>' +
          '<button class="btn btn-ghost theme-btn' + (theme === "dark" ? " active" : "") + '" data-theme-set="dark" type="button">Dark</button>' +
        "</div></div>" + acct
    );
    Array.prototype.forEach.call(document.querySelectorAll(".theme-btn"), function (b) {
      b.addEventListener("click", function () {
        setTheme(b.getAttribute("data-theme-set"));
        Array.prototype.forEach.call(document.querySelectorAll(".theme-btn"), function (x) { x.classList.toggle("active", x === b); });
      });
    });
    var pwBtn = document.getElementById("pwSave");
    if (pwBtn) pwBtn.addEventListener("click", changePassword);
    var delBtn = document.getElementById("delStart");
    if (delBtn) delBtn.addEventListener("click", confirmDeleteStep1);
    var loBtn = document.getElementById("setLogout");
    if (loBtn) loBtn.addEventListener("click", async function () {
      try { await db.auth.signOut(); } catch (e) {}
      window.location.href = "login.html";
    });
  }

  async function changePassword() {
    var p1 = document.getElementById("pw1").value;
    var p2 = document.getElementById("pw2").value;
    if (p1.length < 6) { showToast("Password needs at least 6 characters."); return; }
    if (p1 !== p2) { showToast("Passwords don't match."); return; }
    var res = await db.auth.updateUser({ password: p1 });
    if (res.error) { showToast("Couldn't change password — try again."); return; }
    showToast("Password updated.");
    document.getElementById("pw1").value = "";
    document.getElementById("pw2").value = "";
  }

  function confirmDeleteStep1() {
    openModal(
      '<h2 id="modalTitle">Delete account?</h2>' +
      '<p class="modal-sub">This schedules your account for deletion. Your catalog stays untouched until the timer runs out — you can recover any time within <strong>24 hours</strong>.</p>' +
      '<div class="form-actions">' +
        '<button class="btn btn-ghost" id="delBack1" type="button">Keep my account</button>' +
        '<button class="btn btn-danger" id="delNext1" type="button">Continue</button>' +
      "</div>"
    );
    document.getElementById("delBack1").addEventListener("click", openSettingsModal);
    document.getElementById("delNext1").addEventListener("click", confirmDeleteStep2);
  }

  function confirmDeleteStep2() {
    openModal(
      '<h2 id="modalTitle">Final confirmation</h2>' +
      '<p class="modal-sub">Last chance. After 24 hours your account, books, albums and messages are <strong>permanently erased</strong> and the username is released.</p>' +
      '<div class="form-actions">' +
        '<button class="btn btn-ghost" id="delBack2" type="button">Keep my account</button>' +
        '<button class="btn btn-danger" id="delFinal" type="button">Delete my account</button>' +
      "</div>"
    );
    document.getElementById("delBack2").addEventListener("click", openSettingsModal);
    document.getElementById("delFinal").addEventListener("click", doRequestDeletion);
  }

  async function doRequestDeletion() {
    var btn = document.getElementById("delFinal");
    btn.disabled = true;
    try {
      await callAccountFn("request_deletion");
      showToast("Account scheduled for deletion — recoverable for 24 hours.");
      setTimeout(async function () {
        try { await db.auth.signOut(); } catch (e) {}
        window.location.href = "login.html";
      }, 1200);
    } catch (e) {
      btn.disabled = false;
      showToast("Couldn't schedule deletion — try again.");
    }
  }

  /* Block app access while deletion is pending; offer recovery. */
  function showDeletionGate(user, ts) {
    var deadline = new Date(ts).getTime() + 24 * 3600 * 1000;
    var wrap = document.createElement("div");
    wrap.className = "deletion-gate";
    if (deadline - Date.now() > 0) {
      wrap.innerHTML =
        '<div class="auth-card">' +
          '<h2 class="auth-title">Account scheduled for deletion</h2>' +
          '<p class="auth-sub">You asked to delete this account. When the timer runs out, your books, albums and messages are erased permanently.</p>' +
          '<p class="status-line" id="delCountdown" style="justify-content:center"></p>' +
          '<button class="btn btn-primary" id="delRecover" type="button" style="width:100%">Recover my account</button>' +
          '<button class="auth-skip" id="delLeave" type="button">Log out instead</button>' +
        "</div>";
      document.body.appendChild(wrap);
      var cd = wrap.querySelector("#delCountdown");
      var tick = function () {
        var ms = deadline - Date.now();
        if (ms <= 0) { cd.textContent = "Deletion is being finalized…"; clearInterval(iv); return; }
        var h = Math.floor(ms / 3600000), mm = Math.floor(ms % 3600000 / 60000), ss = Math.floor(ms % 60000 / 1000);
        cd.textContent = "Recover within " + h + "h " + mm + "m " + ss + "s";
      };
      tick();
      var iv = setInterval(tick, 1000);
      wrap.querySelector("#delRecover").addEventListener("click", async function () {
        this.disabled = true;
        try { await callAccountFn("recover"); location.reload(); }
        catch (e) { this.disabled = false; showToast("Couldn't recover — try again."); }
      });
      wrap.querySelector("#delLeave").addEventListener("click", async function () {
        try { await db.auth.signOut(); } catch (e) {}
        window.location.href = "login.html";
      });
    } else {
      wrap.innerHTML = '<div class="auth-card"><h2 class="auth-title">Account deleted</h2><p class="auth-sub">This account has been removed. Sign up again to start a new catalog.</p></div>';
      document.body.appendChild(wrap);
    }
  }

  document.getElementById("settingsBtn").addEventListener("click", openSettingsModal);
  initTheme();
  boot();
})();
