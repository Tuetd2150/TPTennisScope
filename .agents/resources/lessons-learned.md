# TennisScope — Bài học đã đúc kết

Tài liệu này lưu các bài học kỹ thuật từ quá trình xây và debug TennisScope. Đây không phải nơi lưu current ranking hoặc current season totals để hardcode.

## 1. Golden Profile chứng minh pipeline, không phải template hardcode player

ATP #1 từng được dùng làm Golden Profile để debug toàn bộ pipeline end-to-end:

```text
Ranking
-> Profile
-> Career
-> Titles
-> Season backfill
-> Match stats
-> Surface
-> Season aggregation
-> Recent Matches
```

Bài học: sau khi pipeline đã generic, player mới chỉ là input. Không tạo `syncSinner()`, `syncAlcaraz()` hoặc logic theo tên.

## 2. Resolve theo ranking, không theo tên

Lần validation thứ hai chọn `rank = 3` từ latest RankingSnapshot rồi resolve ra player hiện tại.

Bài học: nếu user nói “số 3 thế giới”, code phải resolve Current #3 từ data. Tên player chỉ là sanity check, không phải selector lâu dài.

## 3. ATP Finals = 0 phải là generic behavior

Case ATP #3 đã chứng minh provider có thể trả `tourRankId = 7` với `titlesWon = 0`.

Bài học:

- Trophy Cabinet luôn dựa trên title categories của player hiện tại;
- không hardcode zero;
- không ẩn row chỉ vì zero;
- category hợp lệ với zero khác với missing/malformed provider data.

## 4. `include=stat` là chìa khóa của season backfill

Đã từng gọi player past-matches mà không include stats rồi tưởng provider không cung cấp full season stats.

Sau khi dùng:

```text
include=round,tournament,tournament.court,stat
```

embedded stats xuất hiện đầy đủ cho season test.

Bài học: trước khi thêm endpoint phụ, kiểm tra include/expansion của endpoint chính.

## 5. Không dùng H2H stat từng trận cho full season nếu không cần

Giai đoạn thử nghiệm đã tiêu nhiều quota do Results + per-match H2H stats.

Bài học: một request season có embedded stats tốt hơn hàng chục request per match.

## 6. Daily historical Results không phù hợp để backfill một player

Cách thử ban đầu dùng Results theo ngày đã insert nhiều match không liên quan và khó kiểm soát quota.

Bài học:

- player past-matches: initial/player-specific backfill;
- daily Results: ongoing incremental system-wide sync.

## 7. Surface fallback có thể sai

Tournament-name inference từng phân loại French Open sai do keyword ordering/naming mismatch.

Bài học:

- dùng `courtId`/explicit court trước;
- name fallback chỉ là defensive fallback;
- thêm fallback phải generic, không patch theo từng tournament nếu có provider field tốt hơn.

## 8. Minimal opponent profile là behavior được chấp nhận

Opponent ngoài Top 100 vẫn cần:

- Player record tối thiểu;
- match history;
- stats nếu có;
- route/profile tối thiểu nếu UI hiện hỗ trợ.

Không cần tiêu quota để full-enrich họ.

Nếu sau này lọt Top 100, enrich record hiện có.

## 9. Current Top 100 match rule là OR

Sai:

```text
p1 Top100 AND p2 Top100
```

Đúng:

```text
p1 Top100 OR p2 Top100
```

Nếu không, hệ thống sẽ bỏ mất phần lớn match thật của Top 100 khi gặp qualifier/lower-ranked player.

## 10. Weighted percentages

Không average % từng match.

Dùng tổng numerator / tổng denominator trên toàn season.

Đây là điều kiện quan trọng để stats không bị bias bởi match ngắn/dài khác nhau.

## 11. Career high null guard

Career endpoint có thể trả `bestRank = null` trong một số response.

Bài học: không dùng null để wipe career high hợp lệ đã lưu.

## 12. Empty titles response

Player có thể hợp lệ nhưng không có title categories.

Bài học: `[]` có thể là valid zero-title dataset, nhưng phải phân biệt với malformed/null/unexpected provider response.

## 13. RankingSnapshot phải tích lũy

Ranking history từng chỉ có một điểm vì mới có một snapshot. Đây không phải UI bug.

Bài học: scheduler ranking hằng ngày sẽ làm history tăng tự nhiên; không fake các điểm quá khứ.

## 14. Frontend phải DB-backed

Recent Matches và PlayerPage không nên gọi provider trực tiếp khi render.

Provider sync -> PostgreSQL -> backend API -> frontend.

Điều này giảm quota, tăng tính ổn định và giữ secret ở backend.

## 15. Không viết lại `useApi` nếu không cần

Infinite flashing loop của `useApi` đã được sửa bằng cách ổn định fetcher/dependency.

Bài học: đây là regression-sensitive area. Không refactor lại hook chỉ vì đang sửa player/sync logic.

## 16. Quota accounting phải tính cả retry

Một lần sync thất bại có thể đã tiêu request trước khi DB save fail.

Bài học:

- mỗi actual HTTP attempt phải reserve quota trước;
- retry = request mới;
- log/report exact attempts, không chỉ số logical job.

## 17. Không suy ra provider reset từ local day

Local API_USAGE và provider subscription/reset window có thể không trùng nhau.

Bài học: app budget là safety guard độc lập. Không tăng budget chỉ vì local date vừa đổi nếu provider state chưa cho phép.

## 18. Build trước, live test sau

Dynamic Top 100/scheduler có thể implement và mock-test không tốn provider quota, nhưng production readiness cần controlled live integration test sau đó.

Bài học: cần cả hai lớp:

```text
mock test -> chứng minh logic nội bộ
live test -> chứng minh integration với provider thật
```

## 19. Không suy luận quốc tịch từ nơi sinh (Birthplace != Nationality)

Nơi sinh (`birthplace`) và quốc tịch thể thao chính thức (`countryCode`) là hai khái niệm hoàn toàn khác nhau.
- Nhiều tay vợt sinh ra tại một quốc gia nhưng thi đấu chính thức dưới màu cờ của quốc gia khác.
- Việc dùng birthplace để suy đoán hoặc ghi đè quốc tịch sẽ phá vỡ tính toàn vẹn của dữ liệu provider.
- Bài học: Luôn lấy nationality trực tiếp từ authoritative payload (`country`, `countryAcr`, `country.nameCode`) của Ranking hoặc Profile. Nếu provider trả null, giữ null; không đoán.

## 20. Không dùng Unicode emoji flag trên Windows / Chrome

Windows và Google Chrome không hỗ trợ font color emoji cho regional flags, tự động phân rã Unicode flag emoji thành 2 chữ cái Latinh in hoa (`DE`, `IT`, `ES`), gây ra lỗi giao diện `DE GER`, `IT ITA`, `ES ESP`.
- Bài học: Không dùng Unicode flag emojis. Dùng vector SVG assets (`flag-icons` chuẩn tỉ lệ 4:3) kết hợp ánh xạ nội bộ mã IOC/ATP 3 chữ sang ISO-2 (`GER` -> `de`).
- Mã ISO-2 chỉ dùng nội bộ để chọn CSS class SVG, tuyệt đối không render text ISO-2 ra ngoài UI.
- Fallback khi thiếu country: dùng SVG neutral vector flag + `—`.

## 21. Sự cố Alexander Zverev (ITA -> GER): Root cause & Clean fix

Alexander Zverev từng bị hiển thị `ITA` do một bản ghi minimal match đối đầu trong quá khứ ghi đè vào.
- Bài học:
  1. Fix bằng targeted data repair đúng record bị ảnh hưởng, không viết logic runtime vá riêng cho một player (`if Zverev -> GER`).
  2. Bổ sung generic guard ở repository layer: Minimal Match/Results data tuyệt đối không được phép ghi đè `countryCode` đã có của player.
  3. Precedence thẩm quyền: Ranking provider payload > Profile provider payload > Existing trusted DB data > null.

## 22. Serverless Ephemeral Filesystem & Persistent Storage Invariant

Khi hệ thống chuyển dịch lên Vercel Serverless, filesystem của các Serverless Functions mang tính ephemeral (tạm thời, có thể mất hoặc bị cô lập giữa các invocation) và read-only ở nhiều tầng.
- Mọi logic tải ảnh/file về local disk (ví dụ `storage/player-images/`) trở nên vô nghĩa và gây lỗi trên cloud.
- Bài học:
  1. Không lưu binary media hoặc dynamic asset vào local filesystem trên serverless.
  2. Trường `imagePath` chỉ được kích hoạt khi có Cloud Object Storage (Vercel Blob, AWS S3, Cloudflare R2).
  3. Mọi frontend component phải xử lý fallback mượt mà (icon/initials) khi `imagePath` là null.

## 23. Dọn dẹp dứt điểm tính năng thử nghiệm (Experimental Feature Cleanup)

Khi một thử nghiệm tính năng (như local avatar caching) bị huỷ bỏ hoặc không tương thích kiến trúc:
- Nếu chỉ "tắt" bằng flag mà không dọn dẹp, hệ thống sẽ để lại orphan pending jobs, dead scripts trong `package.json`, dead tests, và dead routes.
- Bài học:
  1. Dọn dẹp toàn diện: code, scripts, static routes, dead tests, và dead disk directories.
  2. Dọn sạch các `PENDING` jobs tồn đọng trong DB nhưng bảo toàn các `COMPLETED` jobs để giữ nguyên audit trail lịch sử.
  3. Không để logic nền (như ranking sync khi ENTER Top 100) tiếp tục sinh ra jobs của tính năng đã ngừng.

## 24. Duy trì tự động Dynamic Ranking Tiers & Hàng đợi ưu tiên (Dynamic Tier Automation & Priority Queueing)

- Top 5 (hay Top 10, Top 100) là các vị trí thứ hạng động (dynamic ranking tiers), tuyệt đối không đồng nhất với các cá nhân cố định.
- Khi ranking cập nhật theo lịch, hệ thống tự động tính toán tập hợp thay đổi ENTER / STAY / LEAVE cho từng tier.
- Player ENTER tier: tự động audit độ phủ dữ liệu (Profile, Career, Titles, Season matches) và enqueue các job còn thiếu với cooldown an toàn (7 ngày) và độ ưu tiên cao (`priority: 1`).
- Player LEAVE tier: bảo toàn 100% dữ liệu lịch sử (Profile, Career, Titles, Matches, Stats), chỉ thôi được ưu tiên tier cao nhất; không xóa bất kỳ bản ghi nào.
- Hàng đợi xử lý (`profile-reconcile`): khi có nhiều job pending tồn đọng, bộ điều phối ưu tiên xử lý các job thuộc dynamic tier cao (Top 5) trước các đối tượng khác, đồng thời bảo đảm mọi job type được enqueue (`PLAYER_PROFILE`, `PLAYER_CAREER`, `PLAYER_TITLES`, `BACKFILL`) đều có worker tiêu thụ, khử trùng lặp `targetKey`, tái sử dụng `existingJobId`, và khi gặp `QuotaExhaustedError` phải trả job về `PENDING` (không đánh `FAILED` hay `COMPLETED` giả).
- Giới hạn ngân sách gộp ở cấp schedule run: một cron chạy nhiều worker (`Profile`, `Career`, `Titles`, `Backfill`) phải bị khóa bởi **tổng budget chung của cả run** (`maxRunRequests`) kèm `safetyBuffer` chừa cho `match-sync` (4 lần/ngày) và `ranking-sync` (1 lần/ngày); tách pha ưu tiên Top 5 chạy trước và giới hạn số job nền Top 100 cũ mỗi run để tránh queue cũ nuốt hết quota 45 req/ngày.
- Freshness policy theo loại dữ liệu: dữ liệu tĩnh (`birthday`, `countryCode`) chỉ bù khi thiếu; dữ liệu tích luỹ (`Career`, `Titles`) và kiểm tra thiếu season matches của Dynamic Top 5 phải được audit cho cả `ENTERED` lẫn `STAYED` (chu kỳ 7–14 ngày) để môi trường Cloud/Neon tự phát hiện và tự lấp đầy gap độc lập với dữ liệu local.
- Phân trang có giới hạn `maxPages` trong `BACKFILL`: khi provider vẫn trả `hasNextPage = true` sau `maxPages`, tuyệt đối không đánh dấu job `COMPLETED`; phải giữ `PENDING` và lưu cursor `nextPage` vào `payload` (cả khi gặp `QuotaExhaustedError` giữa các trang) để các lần chạy sau nối tiếp sạch sẽ trên nền upsert idempotent.
- Phân biệt logical call và HTTP retry attempts khi tính quota: ngay cả khi `match-sync` chặn pagination ở 1 trang (`pageSize=500`, 0 per-match stat calls), cơ chế retry của `TennisApiClient` (`MAX_RETRIES = 2` cho `500/502/503/504`/lỗi mạng) có thể dùng tới `1 + MAX_RETRIES = 3` quota reserves trong worst-case; tất cả đều đi qua `reserveRequest()`.
- Điều kiện OR trong match tracking: trận đấu có ít nhất một tay vợt thuộc dynamic tier bắt buộc được ghi nhận, đảm bảo số liệu thi đấu luôn được cập nhật liên tục qua từng ngày.

## 25. SyncJob Freshness Policy cho Season BACKFILL (Không dùng `matchCount < 10`)

- Ngưỡng đếm số trận (`matchCount < 10`) không phát hiện được dữ liệu season bị thiếu một phần hoặc đã cũ trên Cloud/Neon khi một Dynamic Top 5 player đã tích luỹ được 34, 47 hoặc 83 trận từ lịch sử cũ nhưng chưa pernah `BACKFILL` trên DB hiện tại hoặc lần `BACKFILL` gần nhất đã quá hạn.
- Bài học:
  1. Đánh giá tính đầy đủ/tươi mới của season `BACKFILL` phải dựa trên lịch sử `SyncJob` (`type = BACKFILL`, `targetKey = "${externalId}:${year}"`) với cửa sổ `30` ngày: chưa có `COMPLETED` đáng tin cậy (`finishedAt != null` trong 30 ngày) -> queue; đang `PENDING` hoặc `RUNNING` -> giữ nguyên và chống duplicate; đã `COMPLETED` trong 30 ngày -> không queue lại; quá 30 ngày -> queue lại.
  2. Mọi logic audit/queueing (`rankingSync.service.ts`, `playerEnrichment.service.ts`) phải dùng cùng `SyncJob` freshness gate thay cho giả định ngưỡng số lượng tĩnh, vẫn giữ `matchCount < 10` ở mức phân loại ưu tiên (`priority: 1` vs `2`).



