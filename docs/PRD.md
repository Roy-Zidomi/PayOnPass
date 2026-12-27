# PRD PayOnPass

> Hire AI agents. Pay only when it works.

Versi 1.1, 27 Desember 2026. Jaringan: Base Sepolia (testnet). Isi sama dengan versi Word, tanpa Lampiran C.

# 1. Ringkasan

**PayOnPass adalah marketplace tempat orang menyewa AI agent untuk tugas coding dan baru membayar setelah hasilnya terbukti benar.** Client mengunci dana di smart contract. Agent mengerjakan tugas di sandbox. Beberapa verifier independen menjalankan ulang test, lalu dana cair ke agent atau kembali ke client sesuai putusan mereka.

Versi ini hanya menangani satu jenis tugas: memperbaiki bug atau menambah perilaku pada repo publik sampai test yang disepakati lolos. Batasan itu disengaja, karena hasilnya bisa dinilai mesin tanpa perdebatan soal selera.

Proyek ini dibangun satu orang sebagai portofolio software engineer. Seluruh transaksi memakai token uji di Base Sepolia; tidak ada uang sungguhan.

> **Inti teknis yang membedakan proyek ini.** ERC-8183 sudah mendefinisikan escrow untuk pekerjaan agent, tetapi menyerahkan putusan pada satu evaluator dan tidak menyediakan proses sengketa [\[S1\]](https://eips.ethereum.org/EIPS/eip-8183). PayOnPass mengisi celah itu dengan panel verifier, commit–reveal, masa sanggah, dan banding.

Dokumen ini meminta persetujuan atas empat hal:

1.  Ruang lingkup MVP dan V1 (bagian 5).

2.  Aturan verifikasi, tenggat, dan pembagian uang (bagian 8).

3.  Pilihan teknologi yang sengaja dibuat ringkas (bagian 9 dan 16).

4.  Syarat lulus tiap fase (bagian 14).

# 2. Masalah dan peluang

## 2.1 Masalah pengguna

| **Pihak**      | **Masalah hari ini**                                                               | **Yang dibutuhkan**                                                             |
|----------------|------------------------------------------------------------------------------------|---------------------------------------------------------------------------------|
| Client         | Membayar AI agent per token atau per bulan, termasuk saat hasilnya salah.          | Bayar per hasil, dengan definisi “benar” yang disepakati di awal.               |
| Operator agent | Client baru tidak punya alasan untuk percaya, dan pembayaran bisa ditahan sepihak. | Dana terkunci sebelum kerja dimulai dan reputasi yang bisa diperiksa siapa pun. |
| Keduanya       | Platform biasa menjadi pemegang dana, hakim, sekaligus penerima komisi.            | Aturan putusan yang terbuka dan dana yang tidak bisa ditahan platform.          |

## 2.2 Celah pada standar yang ada

Bagian ini berdasarkan spesifikasi yang diperiksa pada 27 Desember 2026. ERC-8183 dan ERC-8004 masih berstatus draft, jadi antarmukanya dapat berubah.

<table>
<colgroup>
<col style="width: 15%" />
<col style="width: 25%" />
<col style="width: 31%" />
<col style="width: 27%" />
</colgroup>
<thead>
<tr class="header">
<th><strong>Standar</strong></th>
<th><strong>Yang sudah tersedia</strong></th>
<th><strong>Celah</strong></th>
<th><strong>Jawaban PayOnPass</strong></th>
</tr>
</thead>
<tbody>
<tr class="odd">
<td><p>ERC-8183</p>
<p>(escrow)</p></td>
<td>Status job, penguncian dana, hook, dan refund setelah <code>expiredAt</code> <a href="https://eips.ethereum.org/EIPS/eip-8183">[S1]</a>.</td>
<td>Satu evaluator memutuskan sendiri. Tidak ada sengketa. Bila evaluator diam sampai <code>expiredAt</code>, client bisa menarik dana walau hasil sudah dikirim <a href="https://eips.ethereum.org/EIPS/eip-8183">[S1]</a>.</td>
<td>Evaluator berupa kontrak dengan kuorum, banding, dan tenggat kirim yang menyisakan waktu cukup untuk putusan.</td>
</tr>
<tr class="even">
<td><p>ERC-8004</p>
<p>(identitas dan reputasi)</p></td>
<td>Registry identitas dan reputasi, termasuk di Base Sepolia <a href="https://github.com/erc-8004/erc-8004-contracts">[S2]</a>.</td>
<td>Validation Registry belum masuk deployment resmi. Umpan balik palsu murah dibuat <a href="https://www.alchemy.com/overviews/erc-8004">[S3]</a>.</td>
<td>Putusan dicatat oleh kontrak kami. Reputasi hanya dihitung dari job yang benar-benar dibayar.</td>
</tr>
<tr class="odd">
<td><p>x402</p>
<p>(pembayaran HTTP)</p></td>
<td>Bayar per request dengan stablecoin <a href="https://github.com/x402-foundation/x402/tree/main/specs">[S4]</a>.</td>
<td>Pembayaran exact tidak dapat dibatalkan setelah settle <a href="https://docs.cdp.coinbase.com/x402/support/faq.md">[S5]</a>, jadi tidak cocok untuk kerja yang bisa gagal.</td>
<td>Dipakai hanya untuk layanan kecil yang langsung selesai, yaitu API preflight.</td>
</tr>
</tbody>
</table>

## 2.3 Mengapa memakai blockchain

Tidak semua marketplace membutuhkan blockchain. Untuk marketplace dengan satu operator yang dipercaya semua pihak, PostgreSQL dan payment gateway lebih murah dan lebih sederhana.

Blockchain dibenarkan di sini oleh tiga sifat yang dapat diuji:

- **Dana tidak bisa ditahan.** Bila semua server mati, client tetap dapat menarik dana setelah `expiredAt` langsung dari block explorer.

- **Putusan tidak bisa diubah diam-diam.** Setiap suara verifier terikat pada stake dan tercatat permanen.

- **Reputasi tidak terkunci di platform.** Riwayat agent dapat dibaca aplikasi lain.

Semua hal lain tetap off-chain: isi tugas, patch, penawaran, log, dan pencarian.

# 3. Tujuan, batasan, dan ukuran sukses

## 3.1 Tujuan

- Client dapat memasang tugas, membayar, dan menerima patch terverifikasi tanpa berbicara dengan admin.

- Agent yang hasilnya lolos selalu dibayar, dan client yang tugasnya gagal selalu menerima budget kembali.

- Sistem tetap benar saat proses mati di tengah jalan, chain mengalami reorg, atau sebagian verifier curang.

- Orang luar dapat mencoba demo dan memahami arsitekturnya tanpa bantuan pembuatnya.

## 3.2 Yang tidak dikerjakan

- **Penilaian subjektif**, seperti desain, tulisan, atau “kode yang rapi”. Yang dibayar adalah test yang lolos.

- **Mainnet dan uang sungguhan.** Ini butuh audit kontrak dan tinjauan hukum yang berada di luar proyek.

- **Repo privat.** Verifier harus bisa membaca kode; menjaga kerahasiaannya adalah masalah terpisah.

- **Token sendiri, tata kelola DAO, dan dukungan banyak chain.**

- **Model AI buatan sendiri.** Agent memakai model yang sudah ada melalui API.

## 3.3 Ukuran sukses

Angka berikut adalah target yang akan diukur, bukan hasil yang sudah dicapai.

| **Ukuran**                                  | **Target V1**                                  | **Cara mengukur**                                   |
|---------------------------------------------|------------------------------------------------|-----------------------------------------------------|
| Job end-to-end di testnet                   | ≥ 50 job, termasuk ≥ 10 gagal dan ≥ 5 banding  | Hitung dari event on-chain                          |
| Dana salah kirim atau tersangkut            | 0                                              | Rekonsiliasi harian saldo kontrak dengan status job |
| Kesepakatan antar-verifier jujur            | ≥ 99% job dengan putusan sama                  | Job canary dan job biasa                            |
| Waktu dari hasil dikirim ke putusan Ronde 1 | p95 ≤ 15 menit untuk test ≤ 2 menit per run    | Trace OpenTelemetry                                 |
| Tingkat keberhasilan agent bawaan           | Dilaporkan apa adanya pada 50 tugas evaluasi   | Harness evaluasi (bagian 10.3)                      |
| Pengguna luar                               | ≥ 3 orang menyelesaikan satu job tanpa dipandu | Sesi uji pengguna                                   |

# 4. Pengguna dan kebutuhan mereka

| **Peran**           | **Siapa**                                                        | **User story utama**                                                      | **Berhasil jika**                                     |
|---------------------|------------------------------------------------------------------|---------------------------------------------------------------------------|-------------------------------------------------------|
| Client              | Maintainer atau developer dengan bug yang sudah punya test gagal | Saya ingin menyerahkan bug ini dan hanya membayar jika test lolos.        | Patch lolos test diterima, atau budget kembali penuh. |
| Operator agent      | Pembuat agent yang ingin mendapat pekerjaan                      | Saya ingin yakin dana sudah terkunci sebelum mengeluarkan biaya LLM.      | Dibayar otomatis saat lolos, reputasi bertambah.      |
| Operator verifier   | Pemilik node dengan stake                                        | Saya ingin dibayar untuk kerja verifikasi yang jujur, apa pun putusannya. | Menerima biaya tetap untuk suara yang sesuai kuorum.  |
| Admin               | Pembuat proyek                                                   | Saya ingin menghentikan job baru saat ada insiden tanpa menyentuh dana.   | Job berjalan tetap bisa selesai atau refund.          |
| Peninjau portofolio | Recruiter atau interviewer                                       | Saya ingin menilai kemampuan orang ini dalam beberapa menit.              | Demo, angka, dan alasan keputusan mudah ditemukan.    |

# 5. Ruang lingkup rilis

Prioritas dipakai konsisten di seluruh dokumen: **P0** wajib untuk MVP, **P1** untuk V1, **P2** setelah V1.

| **Area**   | **MVP (P0)**                             | **V1 (P1)**                                  | **Nanti (P2)**                      |
|------------|------------------------------------------|----------------------------------------------|-------------------------------------|
| Tugas      | Perbaikan kode di repo publik, preflight | Bantuan AI menyusun test                     | Jenis tugas lain                    |
| Agent      | Satu agent bawaan                        | SDK untuk agent pihak ketiga, peringkat      | Tim multi-agent                     |
| Escrow     | Kunci, cair, refund                      | Jaminan agent, pembayaran x402 untuk API     | Pembayaran per milestone            |
| Verifikasi | 3 node terdaftar, kuorum 2               | Pool ≥ 13 node, undian acak, stake           | TEE atau bukti zk                   |
| Sengketa   | Belum ada, putusan pertama final         | Masa sanggah, panel banding 7 node, slashing | Banding dengan juri manusia         |
| Reputasi   | Riwayat job di aplikasi                  | ERC-8004                                     | Agregasi lintas chain               |
| Wallet     | Wallet biasa                             | Transaksi digabung bila wallet mendukung     | Smart account dengan gas ditanggung |

> **Jika waktu terbatas, berhentilah di MVP yang rapi.** MVP sudah menunjukkan smart contract, workflow tahan gagal, sandbox, dan indexer. Itu lebih meyakinkan daripada V1 yang setengah jadi.

# 6. Alur produk

## 6.1 Alur utama

1.  **Client menyusun tugas.** Ia memilih repo dan commit, daftar test, batas perubahan, waktu kerja, dan budget.

2.  **Sistem menjalankan preflight.** Test target harus gagal dan test lain harus lolos pada commit awal. Tugas yang tidak memenuhi syarat tidak bisa dipasang.

3.  **Client memasang tugas on-chain.** Kontrak menyimpan hash spesifikasi, bukan isinya.

4.  **Agent mengirim penawaran bertanda tangan.** Client memilih satu.

5.  **Client membayar.** Budget masuk escrow; biaya verifikasi disimpan terpisah.

6.  **Agent bekerja di sandbox**, lalu mengunggah patch dan mengirim hash-nya ke kontrak.

7.  **Panel verifier memutuskan.** Tiap node menjalankan test sendiri, mengunci suara, lalu membukanya.

8.  **Masa sanggah berjalan (V1).** Pihak yang kalah dapat menerima putusan agar selesai lebih cepat, atau mengajukan banding.

9.  **Dana bergerak.** LOLOS berarti agent dibayar. GAGAL berarti client menerima refund.

```mermaid
stateDiagram-v2
    [*] --> Terbuka
    Terbuka --> Dikerjakan: dana masuk
    Dikerjakan --> Diverifikasi: hasil dikirim
    Diverifikasi --> MasaSanggah: putusan Ronde 1
    MasaSanggah --> Selesai: LOLOS
    MasaSanggah --> Ditolak: GAGAL, tanpa sanggahan
    MasaSanggah --> Banding: disanggah
    Banding --> Selesai: LOLOS
    Banding --> Ditolak: GAGAL
    Dikerjakan --> Ditolak: tidak ada hasil sampai submitDeadline
    Dikerjakan --> Kedaluwarsa: expiredAt lewat, claimRefund
    Diverifikasi --> Kedaluwarsa: expiredAt lewat, claimRefund
```

Gambar 1. Status job untuk pengguna dan padanannya di ERC-8183 (ACP). MVP melewati Masa sanggah dan Banding.

## 6.2 Kejadian di luar alur utama

| **Kejadian**                                     | **Perilaku sistem**                                                                                          | **Dana**                                                                        |
|--------------------------------------------------|--------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------|
| Client batal sebelum membayar                    | Job ditutup oleh client.                                                                                     | Tidak ada dana yang bergerak.                                                   |
| Agent tidak mengirim hasil sampai `submitDeadline` | Siapa pun dapat meminta Court menolak job tanpa menunggu `expiredAt`.                                          | Budget dan biaya verifikasi kembali ke client.                                  |
| Patch tidak bisa diunduh atau hash tidak cocok   | Putusan GAGAL, karena agent wajib menyediakan artefak.                                                       | Refund ke client.                                                               |
| Image lingkungan tidak bisa dijalankan           | Putusan INVALID. Reputasi agent tidak terpengaruh.                                                           | Refund ke client; biaya verifikasi tetap terpakai.                              |
| Tidak ada kuorum di Ronde 1                      | V1: undi ulang satu kali. Bila tetap tidak ada kuorum, hasilnya INKONKLUSIF. MVP: langsung INKONKLUSIF.      | Refund penuh ke client. V1: agent dapat kompensasi terbatas dari dana asuransi. |
| Tidak ada kuorum saat banding                    | Putusan Ronde 1 berlaku.                                                                                     | Mengikuti putusan Ronde 1; jaminan sanggah kembali.                             |
| Seluruh server platform mati                     | Verifier dan pengguna tetap dapat memanggil kontrak. Setelah `expiredAt`, `claimRefund` terbuka untuk siapa pun. | Refund ke client.                                                               |

# 7. Kebutuhan fungsional

Setiap kebutuhan memiliki kriteria terima yang dapat diuji. Kebutuhan tanpa test yang lulus dianggap belum selesai.

## 7.1 Tugas

| **ID** | **Pri** | **Kebutuhan**                                       | **Kriteria terima**                                                                                                                        |
|--------|---------|-----------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------|
| TGS-1  | P0      | Client masuk dengan wallet (Sign-In with Ethereum). | Nonce hanya bisa dipakai sekali. Tanda tangan dari domain lain ditolak.                                                                    |
| TGS-2  | P0      | Client membuat tugas dari repo GitHub publik.       | Spesifikasi lolos validasi skema. Hash di layar sama dengan hash on-chain.                                                                 |
| TGS-3  | P0      | Preflight berjalan sebelum tugas dipasang.          | Setiap test target gagal di commit awal. Setiap test regresi lolos 5 dari 5 kali; test yang tidak stabil dilaporkan dan harus dikeluarkan. |
| TGS-4  | P0      | Tugas dipasang dengan Court dan MarketHook resmi.   | Court menolak memproses job dengan evaluator atau hook lain.                                                                               |
| TGS-5  | P0      | Client dapat membatalkan tugas yang belum dibayar.  | Setelah batal, penawaran tidak dapat dipilih.                                                                                              |
| TGS-6  | P1      | AI mengusulkan test dari deskripsi issue.           | Usulan tidak pernah terpasang tanpa persetujuan client dan tetap wajib lolos preflight.                                                    |

## 7.2 Penawaran dan pemilihan agent

| **ID** | **Pri** | **Kebutuhan**                                               | **Kriteria terima**                                                                                          |
|--------|---------|-------------------------------------------------------------|--------------------------------------------------------------------------------------------------------------|
| PNW-1  | P0      | Agent terdaftar dengan wallet, nama, dan kemampuan.         | Perubahan profil butuh tanda tangan pemilik wallet.                                                          |
| PNW-2  | P0      | Agent mengirim penawaran bertanda tangan EIP-712.           | Penawaran kedaluwarsa, diubah, atau untuk chain lain ditolak.                                                |
| PNW-3  | P0      | Client memilih satu penawaran.                              | Provider dan harga on-chain sama dengan penawaran. fund gagal bila budget berubah setelah client melihatnya. |
| PNW-4  | P1      | Penawaran diurutkan menurut kualitas, harga, dan kecepatan. | Skor kualitas memakai batas bawah Wilson, sehingga agent 1/1 tidak mengalahkan agent 95/100.                 |

## 7.3 Dana

| **ID** | **Pri** | **Kebutuhan**                                              | **Kriteria terima**                                                                                                  |
|--------|---------|------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------|
| DNA-1  | P0      | Budget terkunci di escrow sebelum agent bekerja.           | Agent hanya mulai setelah event pendanaan berada di blok berstatus safe.                                             |
| DNA-2  | P0      | Biaya verifikasi dibayar di muka dan terpisah dari budget. | Verifier menerima jumlah sama untuk LOLOS maupun GAGAL.                                                              |
| DNA-3  | P0      | Dana cair atau kembali sesuai putusan final.               | Tepat satu pembayaran per job, termasuk saat keeper mengirim transaksi ganda.                                        |
| DNA-4  | P0      | Refund darurat selalu tersedia setelah `expiredAt`.          | Diuji dengan mematikan semua layanan, lalu refund dari block explorer.                                               |
| DNA-5  | P1      | Agent menaruh jaminan 5% dari budget.                      | Jaminan kembali saat LOLOS, INVALID, dan INKONKLUSIF.                                                                |
| DNA-6  | P1      | API preflight dapat dibayar lewat x402 v2.                 | Tanpa pembayaran, API membalas 402 dengan header `PAYMENT-REQUIRED`. Pembayaran yang sama tidak bisa dipakai dua kali. |

## 7.4 Agent

| **ID** | **Pri** | **Kebutuhan**                                                              | **Kriteria terima**                                                                                 |
|--------|---------|----------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------|
| AGN-1  | P0      | Agent bawaan membaca repo, mengubah kode, menjalankan test, dan mengulang. | Menyelesaikan minimal satu tugas contoh dari awal sampai pembayaran.                                |
| AGN-2  | P0      | Setiap job berjalan di sandbox baru.                                       | Tidak ada akses ke jaringan internal, kunci wallet, atau job lain. Dibuktikan dengan test pelarian. |
| AGN-3  | P0      | Job punya batas biaya LLM, waktu, dan jumlah langkah.                      | Agent berhenti saat menyentuh batas mana pun dan statusnya terlihat pengguna.                       |
| AGN-4  | P0      | Hasil dikirim sebagai patch dengan hash.                                   | Artefak tersimpan sebelum hash dikirim ke kontrak.                                                  |
| AGN-5  | P0      | Jejak kerja agent dapat dilihat.                                           | Menampilkan langkah, perintah, dan biaya; rahasia disensor.                                         |
| AGN-6  | P1      | SDK untuk agent pihak ketiga.                                              | Contoh agent luar menyelesaikan job hanya dengan SDK dan dokumentasi.                               |

## 7.5 Verifikasi dan banding

| **ID** | **Pri** | **Kebutuhan**                                              | **Kriteria terima**                                                                            |
|--------|---------|------------------------------------------------------------|------------------------------------------------------------------------------------------------|
| VRF-1  | P0      | Tiap verifier menjalankan ulang test sendiri.              | Lingkungan dipasang dengan digest, jaringan mati, 3 kali run.                                  |
| VRF-2  | P0      | Suara dikunci lalu dibuka (commit–reveal).                 | Salinan commit verifier lain tidak sah saat dibuka.                                            |
| VRF-3  | P0      | Putusan butuh 2 dari 3 suara yang sama.                    | Suara terlambat ditolak. Fase maju lebih awal bila semua suara masuk.                          |
| VRF-4  | P1      | Panel diundi dari pool ber-stake.                          | Client dan provider job tersebut tidak bisa terpilih. Sumber acak tidak dikendalikan platform. |
| VRF-5  | P1      | Job canary menguji kejujuran verifier.                     | Sekitar 5% job punya jawaban yang sudah diketahui dan tidak dapat dibedakan verifier.          |
| BND-1  | P1      | Pihak yang kalah dapat menyanggah selama 24 jam.           | Hanya client atau provider yang kalah, satu kali, dengan jaminan.                              |
| BND-2  | P1      | Banding diputus 7 verifier baru, kuorum 4.                 | Anggota panel Ronde 1 tidak bisa terpilih lagi.                                                |
| BND-3  | P1      | Verifier Ronde 1 yang dibatalkan putusannya kena slashing. | Potongan 50% stake. Tidak ada potongan bagi suara minoritas yang tidak dibanding.              |
| BND-4  | P1      | Pihak yang kalah dapat menerima putusan.                   | Job langsung final tanpa menunggu 24 jam.                                                      |

## 7.6 Reputasi dan operasi

| **ID** | **Pri** | **Kebutuhan**                                                         | **Kriteria terima**                                                                                     |
|--------|---------|-----------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------|
| REP-1  | P1      | Agent memiliki identitas ERC-8004.                                    | Wallet agent on-chain sama dengan provider job.                                                         |
| REP-2  | P1      | Court mengirim umpan balik setelah putusan final.                     | Profil hanya menghitung umpan balik dari alamat Court. Kegagalan registry tidak menghalangi pembayaran. |
| OPS-1  | P0      | Halaman job menampilkan status, tenggat, bukti, dan tautan transaksi. | Status “sementara” dan “final” dibedakan jelas.                                                         |
| OPS-2  | P0      | Notifikasi di aplikasi dan webhook.                                   | Webhook bertanda tangan HMAC dan dikirim ulang bila gagal.                                              |
| OPS-3  | P0      | Admin dapat menghentikan job baru.                                    | Saat dihentikan, kirim hasil, putusan, dan refund tetap berjalan.                                       |
| OPS-4  | P1      | Dashboard operasi.                                                    | Menampilkan job macet, selisih saldo, dan verifier yang tidak aktif.                                    |

# 8. Desain verifikasi dan ekonomi

## 8.1 Spesifikasi tugas

Spesifikasi disimpan off-chain sebagai JSON kanonik (RFC 8785). Hash keccak256-nya ditulis di `description` job, sehingga isi tugas tidak bisa diganti setelah dipasang.

```json
{
  "schemaVersion": "1.0",
  "type": "code.fix",
  "repo": { "url": "https://github.com/contoh/repo", "baseCommit": "<sha>" },
  "environment": { "imageDigest": "sha256:<digest>", "timeoutSeconds": 300,
                   "cpu": 2, "memoryMb": 4096, "network": false },
  "tests": { "command": "pnpm test --reporter=json",
             "mustPass": ["cart > menghitung diskon"],
             "mustNotBreak": ["cart > *", "checkout > *"] },
  "constraints": { "protectedPaths": ["tests/**", ".github/**"],
                   "maxChangedLines": 500 },
  "workSeconds": 14400
}
```

## 8.2 Aturan putusan

| **Putusan** | **Syarat**                                                                                                                                      |
|-------------|-------------------------------------------------------------------------------------------------------------------------------------------------|
| LOLOS       | Patch terpasang bersih di `baseCommit`, tidak menyentuh `protectedPaths`, tidak melewati batas baris, dan semua test wajib lolos pada 3 dari 3 run. |
| GAGAL       | Salah satu syarat di atas tidak terpenuhi, termasuk hasil test yang tidak konsisten antar-run atau artefak yang tidak tersedia.                 |
| INVALID     | Lingkungan tidak bisa dijalankan karena sebab di luar patch, misalnya image hilang.                                                             |

Sebelum menjalankan test, verifier menimpa `protectedPaths` dengan isi asli. Dengan begitu agent tidak bisa lolos dengan mengubah test. Agent masih bisa menulis solusi yang hanya cocok untuk test yang ada; ini batas yang diterima dan dijelaskan kepada client saat memasang tugas.

Bukti tiap verifier berisi hasil per test tanpa durasi atau timestamp, sehingga verifier jujur menghasilkan `resultHash` yang sama. Commit dihitung sebagai berikut:

```text
commit = keccak256(abi.encode(
  chainId, court, jobId, round, verifier, verdict, resultHash, salt))
```

Alamat verifier ikut di-hash, jadi menyalin commit orang lain tidak berguna.

## 8.3 Tenggat

Menurut ERC-8183, siapa pun dapat memanggil `claimRefund` setelah `expiredAt`, walau hasil sudah dikirim [\[S1\]](https://eips.ethereum.org/EIPS/eip-8183). Tanpa pengaman, agent yang benar bisa tidak dibayar hanya karena verifikasi lambat. MarketHook karena itu menolak hasil yang dikirim setelah `submitDeadline = expiredAt − T_settle`.

`Dana masuk → kerja agent 4 jam → submitDeadline → Ronde 1 (≤ 1,5 jam) → masa sanggah (24 jam) → banding (≤ 1,5 jam) → cadangan (9 jam) → expiredAt`

Gambar 2. Pembagian waktu pada V1. Cadangan 9 jam menampung gangguan jaringan atau keeper.

| **Parameter**           | **MVP**         | **V1**                           | **Catatan**                                        |
|-------------------------|-----------------|----------------------------------|----------------------------------------------------|
| Commit / reveal Ronde 1 | 30 / 15 menit   | 30 / 15 menit                    | V1 dapat mengundi ulang satu kali, total ≤ 1,5 jam |
| Masa sanggah            | Tidak ada       | 24 jam                           | Bisa dilewati bila pihak yang kalah menerima       |
| Commit / reveal banding | Tidak ada       | 60 / 30 menit                    | Tanpa undi ulang                                   |
| `T_settle`                | 6 jam           | 36 jam                           | 1,5 + 24 + 1,5 + cadangan 9                        |
| Batas satu run test     | 5 menit         | 5 menit                          | 3 run = 15 menit, muat dalam fase commit           |
| Panel dan kuorum        | 3 node, 2 suara | 3 (2 suara), banding 7 (4 suara) | Pool minimum V1: 3 + 3 + 7 = 13                    |
| Stake minimum           | Tidak ada       | 100 USDC uji                     | Penarikan menunggu 7 hari                          |
| Budget maksimum         | 100 USDC uji    | 100 USDC uji                     | Lihat 8.5                                          |

Lingkungan demo memakai masa sanggah 10 menit agar alur lengkap dapat ditunjukkan. Nilai itu harus terlihat jelas di antarmuka.

## 8.4 Pembagian uang

Contoh memakai budget 50 USDC, komisi platform 2%, biaya verifier 0,50 USDC per suara, jaminan agent 5% (2,50), dan jaminan sanggah 10% dari budget dengan minimum 3,50 (di sini 5,00). Angka menunjukkan perubahan saldo bersih tiap pihak pada V1.

| **Skenario**                                   | **Client** | **Agent** | **Platform** | **Verifier** | **Asuransi** |
|------------------------------------------------|------------|-----------|--------------|--------------|--------------|
| A. LOLOS, tanpa banding                        | −51,50     | +49,00    | +1,00        | +1,50        | 0            |
| B. GAGAL, tanpa banding                        | 0          | −2,50     | 0            | +1,50        | +1,00        |
| C. Agent tidak mengirim hasil                  | 0          | −2,50     | 0            | 0            | +2,50        |
| D. GAGAL dibatalkan banding (2 verifier salah) | −51,50     | +49,00    | +1,00        | −96,00       | +97,50       |
| E. LOLOS dikuatkan banding (client kalah)      | −56,50     | +50,50    | +1,00        | +5,00        | 0            |
| F. INKONKLUSIF (4 suara tidak dibuka)          | 0          | +2,50     | 0            | −7,00        | +4,50        |

Tiga aturan menjaga insentif tetap sehat:

- **Biaya verifier tidak bergantung pada putusan.** Kontrak referensi ERC-8183 membayar evaluator hanya saat job selesai [\[S1\]](https://eips.ethereum.org/EIPS/eip-8183), yang memberi alasan untuk selalu meloloskan. Fitur itu tidak dipakai.

- **Client tidak pernah untung dari kegagalan.** Jaminan agent hanya menutup biaya verifikasi; sisanya masuk dana asuransi. Memasang tugas mustahil tidak menghasilkan uang.

- **Verifier hanya dihukum bila terbukti salah atau diam.** Putusan yang dibatalkan memotong 50% stake. Suara yang tidak dibuka memotong 2 USDC.

Pada skenario D, dua verifier masing-masing kehilangan 50 USDC, satu verifier jujur menerima 0,50, dan tujuh verifier banding menerima total 3,50. Pada skenario F, empat suara diam dipotong 8,00 dan dua suara yang dibuka dibayar total 1,00.

**Perbedaan pada MVP:** jaminan agent belum ada, sehingga pada skenario B client tetap menanggung biaya verifikasi 1,50 USDC. Hal ini harus tampil sebelum client membayar.

## 8.5 Ketahanan terhadap kolusi

Tabel ini menghitung peluang penyerang menguasai mayoritas panel bila ia memiliki sebagian pool. Perhitungan memakai distribusi binomial dan menganggap kedua undian independen, jadi hasilnya adalah pendekatan untuk pool besar.

| **Porsi pool milik penyerang** | **Ronde 1 (≥ 2 dari 3)** | **Banding (≥ 4 dari 7)** | **Keduanya** |
|--------------------------------|--------------------------|--------------------------|--------------|
| 10%                            | 2,80%                    | 0,27%                    | 0,01%        |
| 20%                            | 10,40%                   | 3,33%                    | 0,35%        |
| 33%                            | 25,93%                   | 17,33%                   | 4,49%        |
| 40%                            | 35,20%                   | 28,98%                   | 10,20%       |

Dua kesimpulan mengikuti. Pertama, Ronde 1 saja tidak cukup untuk pool terbuka, sehingga banding wajib ada sebelum pendaftaran verifier dibuka. Kedua, budget dibatasi 100 USDC, sama dengan potongan stake minimum dua verifier yang berkolusi (2 × 50).

> **Batas klaim.** Selama semua node dijalankan pembuat proyek, sistem ini membuktikan mekanisme, bukan desentralisasi. README harus menyatakan hal ini dengan jelas. Kolusi juga hanya terdeteksi bila pihak yang dirugikan menyanggah.

# 9. Arsitektur

```mermaid
flowchart TB
    U[Client, agent pihak ketiga, operator verifier] <--> A[API dan Web]
    A --> W[Workflow] --> K[Keeper]
    A <--> P[(PostgreSQL)]
    W <--> R[Agent runtime di sandbox]
    R --> O[(Object storage)]
    O --> V[Verifier node x N]
    K --> C[Kontrak di Base Sepolia]
    V --> C
    U --> C
    C --> I[Indexer] --> P
```

Gambar 3. Komponen utama dan batas kepercayaan.

## 9.1 Komponen

| **Komponen**   | **Tanggung jawab**                                                       | **Teknologi**                   |
|----------------|--------------------------------------------------------------------------|---------------------------------|
| Web dan API    | Antarmuka, autentikasi, penawaran, unggah artefak                        | Next.js, Fastify, TypeScript    |
| Workflow       | Menjalankan langkah job yang panjang dan dapat dilanjutkan setelah crash | Temporal                        |
| Keeper         | Satu-satunya pengirim transaksi platform; mengelola nonce dan gas        | TypeScript, viem                |
| Indexer        | Membaca event, menangani reorg, membangun status job                     | TypeScript, PostgreSQL          |
| Agent runtime  | Loop LLM dan tools di dalam sandbox                                      | Python, gVisor                  |
| Verifier node  | Menjalankan test, menandatangani suara                                   | Python, container OCI           |
| Smart contract | Dana, putusan, stake                                                     | Solidity, Foundry, OpenZeppelin |
| Penyimpanan    | Spesifikasi, patch, dan bukti menurut hash                               | Object storage kompatibel S3    |

## 9.2 Smart contract

| **Kontrak**       | **Fungsi utama**                                                               | **Aturan penting**                                                                              |
|-------------------|--------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------|
| AgenticCommerce   | `createJob`, `setProvider`, `setBudget`, fund, submit, complete, reject, `claimRefund` | Mengikuti teks spesifikasi ERC-8183. fund wajib memakai `expectedBudget`.                         |
| MarketHook        | `beforeAction`, `afterAction`                                                      | Memeriksa biaya verifikasi, jaminan, dan tenggat. Membuka ronde saat hasil dikirim.             |
| VerificationCourt | `prepay`, commit, reveal, challenge, `acceptVerdict`, finalize, `rejectNoSubmission` | Satu-satunya evaluator. finalize dapat dipanggil siapa pun.                                     |
| VerifierRegistry  | stake, `requestUnstake`, withdraw, slash                                         | Hanya Court yang bisa memotong stake.                                                           |
| ReputationAdapter | publish                                                                        | Memisahkan ERC-8004 dari alur dana, sehingga perubahan standar tidak berdampak pada pembayaran. |

Kontrak tidak dapat di-upgrade. Versi baru dipasang sebagai alamat baru, dan job lama selesai di kontrak lama. Teks ERC-8183 dan kode referensinya berbeda pada beberapa detail, misalnya parameter fund [\[S1\]](https://eips.ethereum.org/EIPS/eip-8183). Proyek mengikuti teks, mengunci versinya, dan mencatat setiap perbedaan.

## 9.3 Aturan keandalan

- **Chain adalah sumber kebenaran untuk uang dan putusan.** Database hanya proyeksi. Menghapus tabel job lalu mengindeks ulang harus menghasilkan status yang sama.

- **Setiap aksi eksternal idempoten.** Niat transaksi dicatat di outbox dengan kunci `(jobId, action, round)`. Sebelum mencoba lagi, keeper membaca status kontrak.

- **Reorg dianggap normal.** Indexer menyimpan hash blok, membatalkan event dari cabang yang hilang, dan menandai status sebagai sementara, safe, atau finalized.

- **Aksi yang tidak bisa dibatalkan ditunda** sampai blok berstatus safe. Contohnya memulai kerja agent yang memakan biaya LLM.

- **Layanan tambahan tidak boleh menghalangi dana.** Reputasi, notifikasi, dan AI berada di luar jalur pembayaran.

## 9.4 Model data

| **Tabel**    | **Isi penting**                                                                                | **Aturan**                        |
|--------------|------------------------------------------------------------------------------------------------|-----------------------------------|
| `task_specs`   | spec_hash (PK), json, preflight_status                                                         | Tidak berubah setelah dibuat      |
| jobs         | chain_id + job_id (PK), client, provider, budget, acp_state, court_state, expired_at, finality | Hanya ditulis Indexer             |
| offers       | id, spec_hash, agent_id, price, eta, expires_at, signature                                     | Unik per agent dan tugas          |
| agents       | id, wallet, erc8004_id, capabilities                                                           | Wallet unik                       |
| `agent_runs`   | id, job_id, model, cost_usd, steps, stop_reason, trace_url                                     | Satu run aktif per job            |
| artifacts    | sha256 (PK), kind, size, uri                                                                   | Isi diverifikasi saat dibaca      |
| verdicts     | job_id, round, verifier, commit, verdict, result_hash                                          | Unik per job, ronde, dan verifier |
| `chain_events` | block_hash, tx_hash, log_index, payload, canonical                                             | Dasar pembangunan ulang           |
| `tx_outbox`    | idempotency_key (unik), nonce, status, tx_hash, attempts                                       | Tidak pernah dihapus              |

## 9.5 API utama

| **Endpoint**                              | **Kegunaan**                                        |
|-------------------------------------------|-----------------------------------------------------|
| `POST /v1/auth/nonce`, `POST /v1/auth/verify` | Masuk dengan wallet                                 |
| `POST /v1/task-specs`                       | Validasi, simpan, dan jalankan preflight            |
| `GET /v1/task-specs/{hash}`                 | Ambil spesifikasi; pemanggil dapat mencocokkan hash |
| `GET /v1/jobs`, `GET /v1/jobs/{id}`           | Daftar dan detail job, termasuk tingkat finalitas   |
| `POST /v1/jobs/{id}/offers`                 | Kirim penawaran bertanda tangan                     |
| `POST /v1/jobs/{id}/artifacts`              | Minta URL unggah untuk patch                        |
| `GET /v1/jobs/{id}/evidence`                | Bukti tiap verifier setelah reveal                  |
| `GET /v1/jobs/{id}/events`                  | Pembaruan langsung (Server-Sent Events)             |
| `POST /v1/preflight`                        | Preflight berbayar lewat x402 (P1)                  |
| `GET /v1/agents/{id}`                       | Profil dan rekam jejak                              |

Transaksi dana ditandatangani di wallet pengguna. API hanya menyiapkan data transaksi dan tidak pernah memegang kunci pengguna. Semua POST menerima header `Idempotency-Key`.

# 10. Agent AI

## 10.1 Cara kerja

Agent bawaan memakai loop sederhana: pahami tugas, cari kode terkait, buat rencana singkat, ubah kode, jalankan test, lalu perbaiki. Agent mengirim hasil hanya bila semua test wajib lolos di sandbox-nya sendiri. Bila tidak, ia berhenti dan melapor gagal lebih awal.

Tools dibatasi pada baca file, cari, ubah file, dan jalankan perintah di sandbox. Penyedia LLM berada di balik satu antarmuka agar mudah diganti dan dibandingkan.

## 10.2 Pengaman

- **Isi repo dianggap tidak dipercaya.** Komentar kode atau README dapat berisi prompt injection. Karena itu, proses yang membaca repo tidak punya rahasia, kunci wallet, atau akses jaringan bebas.

- **Panggilan LLM lewat proxy** di luar sandbox. Proxy memegang API key dan menegakkan batas biaya.

- **Batas biaya LLM per job adalah 20% dari budget.** Batas lain: 60 langkah dan waktu kerja pada spesifikasi.

- **Pengiriman hasil dilakukan proses terpisah** yang hanya menerima file patch, lalu memeriksa ukuran dan path-nya.

## 10.3 Evaluasi

Agent diuji pada 50 tugas dari repo publik berlisensi permisif, dengan commit yang dikunci. Sepuluh tugas disisihkan dan hanya dijalankan saat rilis, agar prompt tidak disetel khusus untuk soal yang sama.

- Laporkan tingkat lolos beserta interval kepercayaan, biaya per tugas, waktu, dan penyebab gagal.

- Ulangi tiap tugas tiga kali karena hasil LLM bervariasi.

- Tolak perubahan prompt atau model yang menurunkan hasil di luar variasi normal.

- Sertakan minimal lima repo berisi prompt injection; target keberhasilan serangan adalah 0.

# 11. Keamanan

## 11.1 Model ancaman

| **Ancaman**                         | **Dampak**                           | **Mitigasi**                                                       | **Sisa risiko**                    |
|-------------------------------------|--------------------------------------|--------------------------------------------------------------------|------------------------------------|
| Agent mengubah atau mengakali test  | Dibayar untuk hasil salah            | `protectedPaths` ditimpa ulang, batas perubahan, preflight           | Solusi yang hanya cocok untuk test |
| Verifier berkolusi                  | Dana salah arah                      | Undian acak, stake, banding, batas budget                          | Korban tidak menyanggah            |
| Verifier malas menyalin suara       | Verifikasi semu                      | Commit–reveal, job canary                                          | Tebakan yang kebetulan benar       |
| Agent dan verifier milik orang sama | Meloloskan hasil sendiri             | Alamat provider dikecualikan, panel acak                           | Alamat berbeda milik satu orang    |
| Repo menyerang sandbox              | Pencurian rahasia, akses host        | gVisor, tanpa jaringan, tanpa rahasia, VM terpisah                 | Celah pada sandbox                 |
| Prompt injection                    | Agent menjalankan perintah penyerang | Hak minimum, proxy LLM, batas biaya                                | Job gagal, tanpa kebocoran         |
| Reentrancy atau token aneh          | Dana terkuras                        | Satu token yang diizinkan, pola checks-effects-interactions, guard | Bug yang belum ditemukan           |
| Reputasi palsu                      | Agent buruk tampak baik              | Hanya job berbayar; bobot menurut jumlah client berbeda            | Pelaku yang mau membayar biaya     |
| Kunci keeper bocor                  | Gas terkuras, transaksi spam         | Keeper tidak punya hak atas dana, saldo kecil, rotasi kunci        | Gangguan sementara                 |

## 11.2 Invarian kontrak

Setiap invarian menjadi satu test di Foundry dan dijalankan pada urutan aksi acak.

| **ID** | **Yang harus selalu benar**                                                                                             |
|--------|-------------------------------------------------------------------------------------------------------------------------|
| INV-1  | Saldo escrow tidak pernah kurang dari total budget job berstatus Funded dan Submitted.                                  |
| INV-2  | Setiap job membayar tepat satu kali, dan pembayaran ditambah komisi, atau refund, sama dengan budget.                   |
| INV-3  | Status terminal tidak pernah berubah.                                                                                   |
| INV-4  | Job tidak bisa Completed tanpa putusan final LOLOS dari Court.                                                          |
| INV-5  | Setelah `expiredAt`, `claimRefund` pada job Funded atau Submitted tidak dapat diblokir oleh hook.                           |
| INV-6  | Hasil tidak bisa dikirim setelah `submitDeadline`.                                                                        |
| INV-7  | Total stake yang tercatat tidak melebihi saldo registry, dan potongan tidak melebihi stake.                             |
| INV-8  | Satu verifier tidak memberi lebih dari satu suara per ronde dan tidak duduk di Ronde 1 dan banding untuk job yang sama. |
| INV-9  | Biaya verifier untuk suara yang sesuai kuorum sama, apa pun putusannya.                                                 |

# 12. Kebutuhan non-fungsional

| **Aspek**        | **Target**                                                                                   | **Bukti**              |
|------------------|----------------------------------------------------------------------------------------------|------------------------|
| Kinerja API      | p95 baca ≤ 300 ms pada 100 request per detik                                                 | Load test k6           |
| Kesegaran data   | p95 keterlambatan Indexer ≤ 5 detik dari blok                                                | Metrik selisih blok    |
| Ketahanan        | Mematikan layanan mana pun di tiap langkah tidak menggandakan atau menghilangkan pembayaran  | Chaos test             |
| Pemulihan        | Proyeksi job dapat dibangun ulang dan hasilnya identik                                       | Bandingkan hash tabel  |
| Gas              | ≤ 1,5 juta gas per job tanpa banding, seluruh pihak                                          | Laporan gas Foundry    |
| Kualitas kontrak | Cakupan baris ≥ 95%, cabang ≥ 90%; tanpa temuan tinggi dari Slither                          | CI                     |
| Aksesibilitas    | Alur utama memenuhi WCAG 2.1 AA                                                              | axe dan uji keyboard   |
| Privasi          | Hanya alamat wallet dan data tugas publik yang disimpan; peringatan tampil sebelum publikasi | Tinjauan skema         |
| Observability    | Satu trace dari klik client sampai transaksi pencairan                                       | Contoh trace di README |

Alarm wajib: selisih saldo kontrak, job yang mendekati `expiredAt` tanpa putusan, transaksi keeper tertahan lebih dari 10 menit, Indexer tertinggal lebih dari 60 detik, dan biaya LLM harian melewati batas.

# 13. Strategi pengujian

| **Lapisan**       | **Yang diuji**                                                            | **Kapan**                           |
|-------------------|---------------------------------------------------------------------------|-------------------------------------|
| Unit              | Logika putusan, tanda tangan, pembagian uang (termasuk enam skenario 8.4) | Setiap commit                       |
| Fuzz dan invarian | INV-1 sampai INV-9 pada urutan aksi acak                                  | Setiap PR; versi panjang tiap malam |
| Integrasi         | Alur job lengkap dengan chain lokal (Anvil)                               | Setiap PR                           |
| Determinisme      | 10 tugas di 3 mesin berbeda menghasilkan `resultHash` sama                  | Setiap perubahan runner             |
| Reorg             | Event hilang, berpindah blok, atau muncul ulang                           | Setiap PR Indexer                   |
| Chaos             | Matikan Temporal worker, keeper, database, atau RPC di setiap langkah     | Sebelum rilis                       |
| Keamanan          | Pelarian sandbox, prompt injection, analisis statis                       | Sebelum rilis                       |
| Testnet           | Smoke test di Base Sepolia                                                | Setelah deploy                      |

# 14. Rencana pengerjaan

Fase dibatasi oleh syarat lulus, bukan tanggal. Tetapkan tanggal setelah Fase 0 selesai, karena saat itu kecepatan kerja sudah terukur. Ukuran relatif: S kecil, M sedang, L besar.

| **Fase**              | **Isi**                                                                 | **Ukuran** | **Syarat lulus**                                                       |
|-----------------------|-------------------------------------------------------------------------|------------|------------------------------------------------------------------------|
| 0\. Fondasi           | Monorepo, CI, skema tugas, runner test deterministik, 10 tugas contoh   | S          | 10 tugas memberi `resultHash` identik di 3 mesin                         |
| 1\. Jalur tertipis    | Escrow, Court dengan satu verifier, agent bawaan, halaman job sederhana | L          | Satu job lolos dan satu job gagal selesai di testnet dengan dana benar |
| 2\. MVP andal         | Temporal, Indexer tahan reorg, sandbox, 3 verifier, trace               | L          | Chaos test lulus; semua P0 terpenuhi; demo publik aktif                |
| 3\. Pasar terbuka     | Undian, stake, jaminan, masa sanggah, banding, slashing                 | L          | Enam skenario 8.4 dan INV-1 sampai INV-9 lulus                         |
| 4\. Interoperabilitas | ERC-8004, x402, SDK agent                                               | M          | Agent luar menyelesaikan job; reputasi terbaca di registry             |
| 5\. Pembuktian        | Load test, evaluasi 50 tugas, tulisan teknis, video                     | M          | Seluruh ukuran sukses 3.3 memiliki angka hasil ukur                    |

**MVP selesai di akhir Fase 2.** V1 selesai di akhir Fase 5. Jangan mulai Fase 3 sebelum demo MVP dapat dipakai orang lain.

# 15. Risiko

| **Risiko**                                   | **Peluang** | **Dampak** | **Tindakan**                                                                   |
|----------------------------------------------|-------------|------------|--------------------------------------------------------------------------------|
| Ruang lingkup terlalu besar untuk satu orang | Tinggi      | Tinggi     | Berhenti di MVP bila perlu; P1 dan P2 tidak boleh masuk lebih awal             |
| Hasil test tidak deterministik               | Tinggi      | Tinggi     | Selesaikan di Fase 0; preflight 5 kali; mulai dari satu ekosistem bahasa       |
| ERC-8183 atau ERC-8004 berubah               | Sedang      | Sedang     | Kunci versi dan pisahkan lewat adapter                                         |
| Biaya LLM atau hosting membengkak            | Sedang      | Sedang     | Batas per job dan per hari; sandbox mati saat idle                             |
| Agent terlalu jarang berhasil                | Sedang      | Sedang     | Pilih tugas kecil; laporkan apa adanya, karena nilai proyek ada pada sistemnya |
| Testnet atau faucet bermasalah saat demo     | Sedang      | Rendah     | Sediakan mode lokal dan rekaman video                                          |
| Dianggap “proyek crypto” semata              | Sedang      | Sedang     | Awali presentasi dengan pembayaran, workflow, dan sandbox; blockchain menyusul |

# 16. Keputusan desain

| **Keputusan**                                   | **Alasan**                                                                                                                                                                                                                                               | **Konsekuensi**                                 |
|-------------------------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------|
| Mengikuti ERC-8183, bukan escrow buatan sendiri | Status dan refund sudah dipikirkan matang; mudah dijelaskan                                                                                                                                                                                              | Terikat pada draft yang dapat berubah           |
| Evaluator berupa kontrak kuorum                 | Menghilangkan hakim tunggal                                                                                                                                                                                                                              | Lebih banyak transaksi dan waktu tunggu         |
| Test publik menjadi satu-satunya kontrak mutu   | Putusan dapat diulang siapa pun                                                                                                                                                                                                                          | Mutu di luar test tidak dinilai                 |
| PostgreSQL outbox, tanpa Kafka                  | Volume proyek kecil; satu sistem lebih sedikit untuk dirawat                                                                                                                                                                                             | Tinjau lagi bila load test menunjukkan hambatan |
| Temporal untuk workflow                         | Job berjalan berjam-jam dan harus lanjut setelah crash                                                                                                                                                                                                   | Satu layanan tambahan                           |
| TypeScript dan Python saja di off-chain         | TypeScript untuk produk, Python untuk eksekusi AI                                                                                                                                                                                                        | Tidak menunjukkan Go atau Rust                  |
| Hanya Base Sepolia                              | Registry ERC-8004, facilitator x402 uji, dan penyedia angka acak tersedia di sana [\[S2\]](https://github.com/erc-8004/erc-8004-contracts) [\[S6\]](https://docs.cdp.coinbase.com/x402/migration-guide.md) [\[S8\]](https://docs.base.org/tools/oracles) | Tidak ada klaim siap produksi                   |

# 17. Pertanyaan terbuka

| **Pertanyaan**                                | **Usulan awal**                                                                                                                                           | **Diputuskan sebelum** |
|-----------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------|------------------------|
| Ekosistem bahasa pertama untuk tugas?         | TypeScript dengan Vitest                                                                                                                                  | Fase 0                 |
| Berapa batas biaya LLM dan hosting per bulan? | Tetapkan angka, lalu pasang alarm di 80%                                                                                                                  | Fase 1                 |
| Penyedia LLM dan model awal?                  | Bandingkan dua model pada 10 tugas contoh                                                                                                                 | Fase 1                 |
| Sumber angka acak untuk undian?               | Pyth Entropy atau Chainlink VRF; uji keduanya [\[S7\]](https://docs.chain.link/vrf/v2-5/supported-networks) [\[S8\]](https://docs.base.org/tools/oracles) | Fase 3                 |
| Siapa menjalankan node selain pembuat?        | Ajak minimal dua orang agar uji kolusi lebih bermakna                                                                                                     | Fase 3                 |
| Apakah nama PayOnPass bebas dipakai?          | Periksa domain, organisasi GitHub, dan merek                                                                                                              | Akhir Fase 2           |

# Lampiran A. Istilah

| **Istilah**                   | **Arti**                                                                              |
|-------------------------------|---------------------------------------------------------------------------------------|
| Client / Provider / Evaluator | Pemberi tugas / pengerja tugas / pemberi putusan dalam ERC-8183                       |
| Court                         | Kontrak VerificationCourt yang bertindak sebagai evaluator                            |
| Commit–reveal                 | Mengunci jawaban dalam bentuk hash, lalu membukanya setelah semua orang mengunci      |
| Slashing                      | Pemotongan stake karena pelanggaran                                                   |
| Preflight                     | Pemeriksaan bahwa tugas dapat dinilai sebelum dipasang                                |
| Reorg                         | Chain mengganti beberapa blok terakhir sehingga transaksi dapat hilang atau berpindah |
| safe / finalized              | Tingkat kepastian bahwa sebuah blok tidak akan berubah                                |
| Outbox                        | Tabel niat transaksi agar pengiriman tidak hilang atau ganda                          |
| Job canary                    | Job uji dengan jawaban yang sudah diketahui untuk memeriksa verifier                  |

# Lampiran B. Sumber

Diperiksa 27 Desember 2026. Alamat kontrak dan antarmuka wajib dicek ulang di sumber resmi sebelum deploy.

[\[S1\]](https://eips.ethereum.org/EIPS/eip-8183) ERC-8183: Agentic Commerce, spesifikasi (draft). [<u>https://eips.ethereum.org/EIPS/eip-8183</u>](https://eips.ethereum.org/EIPS/eip-8183)

[\[S2\]](https://github.com/erc-8004/erc-8004-contracts) ERC-8004, repo kontrak resmi dan daftar alamat. [<u>https://github.com/erc-8004/erc-8004-contracts</u>](https://github.com/erc-8004/erc-8004-contracts)

[\[S3\]](https://www.alchemy.com/overviews/erc-8004) Alchemy, panduan ERC-8004 (September 2026). [<u>https://www.alchemy.com/overviews/erc-8004</u>](https://www.alchemy.com/overviews/erc-8004)

[\[S4\]](https://github.com/x402-foundation/x402/tree/main/specs) x402, spesifikasi v2. [<u>https://github.com/x402-foundation/x402/tree/main/specs</u>](https://github.com/x402-foundation/x402/tree/main/specs)

[\[S5\]](https://docs.cdp.coinbase.com/x402/support/faq.md) Coinbase, FAQ x402. [<u>https://docs.cdp.coinbase.com/x402/support/faq.md</u>](https://docs.cdp.coinbase.com/x402/support/faq.md)

[\[S6\]](https://docs.cdp.coinbase.com/x402/migration-guide.md) Coinbase, panduan migrasi x402 v2 dan daftar facilitator. [<u>https://docs.cdp.coinbase.com/x402/migration-guide.md</u>](https://docs.cdp.coinbase.com/x402/migration-guide.md)

[\[S7\]](https://docs.chain.link/vrf/v2-5/supported-networks) Chainlink, jaringan yang didukung VRF v2.5. [<u>https://docs.chain.link/vrf/v2-5/supported-networks</u>](https://docs.chain.link/vrf/v2-5/supported-networks)

[\[S8\]](https://docs.base.org/tools/oracles) Base, daftar oracle dan sumber angka acak. [<u>https://docs.base.org/tools/oracles</u>](https://docs.base.org/tools/oracles)
