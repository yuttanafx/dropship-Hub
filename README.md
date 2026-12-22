# Dropship + Affiliate Hub: backend (alpha)

## เริ่มใช้งาน
1. ติดตั้ง Node.js 20.6 ขึ้นไป
2. `npm install`
3. คัดลอก `.env.example` เป็น `.env` แล้วใส่ ANTHROPIC_API_KEY และตั้ง APP_API_KEY เอง
4. `npm start` แล้วเปิด http://localhost:3000/api/health

## 2 โหมด (ส่งใน field `mode`)
- `dropship`  เราเป็นผู้ขาย คิดต้นทุน ค่าธรรมเนียม ค่าส่ง ค่าแอด การคืนของ
- `affiliate` ได้ค่าคอมมิชชัน คิดจากราคา x คอม% หักค่าแอด

## ตัวอย่างเรียก
curl -X POST localhost:3000/api/calc -H "content-type: application/json" -H "x-api-key: change-me" \
  -d '{"mode":"dropship","price":299,"cost":150,"feePct":6,"payPct":3,"adsPerOrder":30,"returnPct":5}'

## Endpoints
- GET  /api/health
- POST /api/calc                 คำนวณกำไรและค่าแอดสูงสุด
- POST /api/products/analyze     AI ให้คะแนนสินค้าที่คุณส่งมา (candidates)
- POST /api/content              AI เขียนโพส พาดหัวแอด สคริปต์วิดีโอ
- GET/POST/DELETE /api/products  บันทึกสินค้า (ไฟล์ db.json)
- POST /api/settings/keys      บันทึกคีย์ AI (provider: claude|gemini|openai) ต้องตั้ง APP_API_KEY ก่อน
- POST /api/settings/provider  เลือก AI ตัวหลัก
- GET  /api/integrations/status

## ยังไม่ทำในอัลฟา
- เชื่อม Lazada (ต้องมี App Key จาก open.lazada.com)
- เชื่อม Facebook/Meta Ads (ต้องผ่านรีวิวแอป)
- ดึงสินค้ายอดฮิตอัตโนมัติ: ตอนนี้คุณส่งรายการมาให้ AI วิเคราะห์ ต่อแหล่งข้อมูลทางการทีหลัง
- ใส่ฐานข้อมูลจริงก่อนใช้กับข้อมูลลูกค้า (db.json ใช้ทดลองเท่านั้น)

## เว็บกลาง
ไฟล์หน้าเว็บอยู่ที่ `public/index.html` เซิร์ฟเวอร์เสิร์ฟให้เองที่ `/` เปิดเว็บแล้วกดล็อกอิน ใส่ที่อยู่เซิร์ฟเวอร์ตัวเอง
(เช่น https://ชื่อโดเมนของคุณ) กับรหัสผ่านที่ตั้งใน `APP_API_KEY` จากนั้นไปที่ ตั้งค่า > AI เพื่อใส่คีย์ Claude / Gemini / GPT

## ขึ้น GitHub
```
git init
git add .
git status        # ตรวจว่าไม่มี .env, keys.json, db.json
git commit -m "alpha"
git branch -M main
git remote add origin https://github.com/<ชื่อคุณ>/<ชื่อ repo>.git
git push -u origin main
```
ตั้ง repo เป็น Private

## ติดตั้งบนเซิร์ฟเวอร์ (Render / Railway / VPS)
- Build: `npm install`  Start: `npm start`
- ตั้งค่า Environment Variables แทนไฟล์ .env: APP_API_KEY (ตั้งรหัสยาว ๆ) และคีย์ AI ถ้าต้องการ
- ใช้ https เสมอ
- บริการที่ไฟล์หายเมื่อรีสตาร์ต (เช่น แพ็กเกจฟรีของ Render) ต้องต่อดิสก์ถาวรหรือย้ายไปฐานข้อมูล ไม่งั้น db.json และ keys.json จะหาย

## ติดตั้งบน Vercel
1. push โค้ดขึ้น GitHub แล้วใน Vercel กด Add New > Project > Import repo นี้ (ไม่ต้องตั้ง Build Command)
2. ในโปรเจกต์ไปที่ Storage / Marketplace เพิ่ม Upstash Redis แล้ว Connect กับโปรเจกต์
3. Settings > Environment Variables ใส่ APP_API_KEY (รหัสยาว ๆ) และ ANTHROPIC_API_KEY
4. Redeploy แล้วเปิด https://<โปรเจกต์>.vercel.app/api/health
