// 네트워크 우선 서비스워커 - 온라인이면 항상 최신 파일, 오프라인/통신 불량일 때는 캐시로 연다.
// (캐시 우선이었을 때 아이콘/매니페스트가 옛날 것으로 남는 문제가 있었음)
// 데이터는 전부 localStorage에 있으므로 여기서 캐시하는 건 앱 껍데기(HTML/JS/매니페스트/아이콘)뿐이다.
// 2026-11-14: 통신이 약하면 fetch가 한참 매달려 있다 실패하므로, 3초 안에 응답이 없으면 캐시로 먼저 연다.
// (주의: 이 파일은 PowerShell Get-Content/Set-Content로 고치지 말 것 - 한글 주석이 깨지면서
//  줄바꿈이 사라져 cache.addAll 줄이 주석에 먹혀 오프라인 캐시가 비는 사고가 있었음)
var CACHE_NAME = "drinklog-v29";
var SHARE_CACHE = "share-inbox";
var NET_TIMEOUT_MS = 3000;
var ASSETS = [
  "./",
  "./index.html",
  "./app.js",
  "./manifest.json",
  "./icon-192.png",
  "./icon-512.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      // HTTP 캐시를 거치지 않고 서버에서 새로 받아 저장
      return cache.addAll(ASSETS.map(function (u) { return new Request(u, { cache: "reload" }); }));
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== CACHE_NAME && k !== SHARE_CACHE && k !== MED_CACHE; })
            .map(function (k) { return caches.delete(k); })
      );
    })
  );
  self.clients.claim();
});

function fromCache(req) {
  return caches.match(req, { ignoreSearch: true }).then(function (hit) {
    if (hit) return hit;
    // 페이지 이동 요청은 주소가 조금 달라도 앱 화면(index.html)으로 연다
    if (req.mode === "navigate") return caches.match("./index.html");
    return undefined;
  });
}

// 2026-11-17: PICOOC 측정 보고서 이미지를 안드로이드 "공유"로 받기 (manifest share_target).
// 받은 사진을 share-inbox 캐시에 잠깐 넣어두고 앱을 ?shared=1로 열면, 앱이 꺼내서 글자 인식으로
// 체중/체지방률을 채운다.
function handleShare(req) {
  return req.formData().then(function (form) {
    var file = form.get("media");
    var text = [form.get("title"), form.get("text")].filter(Boolean).join("\n");
    return caches.open(SHARE_CACHE).then(function (cache) {
      var jobs = [];
      if (file && file.size) {
        jobs.push(cache.put("./__shared_image", new Response(file, { headers: { "Content-Type": file.type || "image/png" } })));
      }
      jobs.push(cache.put("./__shared_text", new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } })));
      return Promise.all(jobs);
    });
  }).then(function () {
    return Response.redirect("./index.html?shared=1", 303);
  }).catch(function () {
    return Response.redirect("./index.html?shared=err", 303);
  });
}

// 2026-12-02: 약 알림 푸시. 사무실 PC(med_push/send_med_push.py)가 매일 08:30에 보낸다.
// 앱이 오늘 복용 체크를 하면 med-state 캐시에 날짜를 적어두고, 이미 먹은 날은 조용히 넘긴다.
var MED_CACHE = "med-state";
function swToday() {
  var d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function medTakenToday() {
  return caches.open(MED_CACHE).then(function (c) { return c.match("./__med_taken"); })
    .then(function (r) { return r ? r.text() : ""; })
    .then(function (t) { return t === swToday(); })
    .catch(function () { return false; });
}
self.addEventListener("push", function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {}
  // 2026-12-17: 약이 아닌 일회성 알림(피아노 레슨 등). 약 복용 여부와 상관없이 항상 띄우고 '먹었어' 버튼은 없다.
  if (data.kind === "piano") {
    event.waitUntil(self.registration.showNotification(data.title || "🎹 피아노 레슨", {
      body: data.body || "",
      tag: data.tag || "piano",
      renotify: true,
      requireInteraction: true,
      vibrate: [300, 150, 300],
      icon: "./icon-192.png",
      badge: "./icon-192.png"
    }));
    return;
  }
  event.waitUntil(medTakenToday().then(function (taken) {
    if (taken) {
      // 크롬은 푸시를 받으면 알림을 꼭 띄워야 해서, 조용히 띄우고 바로 닫는다
      return self.registration.showNotification("✅ 오늘 약은 이미 먹었어요", { tag: "med", silent: true })
        .then(function () { return self.registration.getNotifications({ tag: "med" }); })
        .then(function (ns) { ns.forEach(function (n) { n.close(); }); });
    }
    return self.registration.showNotification(data.title || "💊 약 먹을 시간이에요", {
      body: data.body || "먹었으면 '먹었어'를 눌러주세요",
      tag: "med",
      renotify: true,
      requireInteraction: true,
      vibrate: [300, 150, 300, 150, 300],
      icon: "./icon-192.png",
      badge: "./icon-192.png",
      actions: [{ action: "take", title: "💊 먹었어" }]
    });
  }));
});
self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = new URL("./index.html?tab=med" + (event.action === "take" ? "&med=take" : ""), self.location.href).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].url.indexOf(self.registration.scope) === 0 && "navigate" in list[i]) {
        return list[i].navigate(url).then(function (c) { return c && c.focus(); });
      }
    }
    return self.clients.openWindow(url);
  }));
});

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method === "POST" && new URL(req.url).pathname.slice(-13) === "/share-target") {
    event.respondWith(handleShare(req));
    return;
  }
  if (req.method !== "GET") return;
  if (new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(new Promise(function (resolve) {
    var done = false;
    function finish(resp) {
      if (!done && resp) { done = true; resolve(resp); }
    }

    var net = fetch(req).then(function (resp) {
      if (resp && resp.ok) {
        var copy = resp.clone();
        caches.open(CACHE_NAME).then(function (cache) { cache.put(req, copy); });
      }
      return resp;
    });

    // 3초 지나도 응답이 없으면 캐시로 먼저 띄운다 (네트워크 응답은 뒤에서 캐시만 갱신)
    var timer = setTimeout(function () {
      fromCache(req).then(finish);
    }, NET_TIMEOUT_MS);

    net.then(function (resp) {
      clearTimeout(timer);
      finish(resp);
    }).catch(function () {
      clearTimeout(timer);
      fromCache(req).then(function (hit) {
        finish(hit || new Response("오프라인이고 저장된 화면도 없어요. 통신 되는 곳에서 한 번 열어주세요.",
          { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } }));
      });
    });
  }));
});
