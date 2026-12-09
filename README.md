# 服装 OEM/ODM 独立站方案

本项目用英文询价站、买家项目页和内部工作台，按**一个项目编号、可追溯的报价版本、每个付款节点一张账单**组织服装 OEM / ODM。本地运行仍是演示：只监听本机，结账可以模拟。`NODE_ENV=production` 时，进程在公网地址、正式 Stripe、卖家邮箱和 SMTP 未齐之前拒绝启动，页面也不再发布未核验的公司主体。

## 本地运行与验收

要求 Node.js 24。项目使用 Node 自带的 HTTP、测试工具和 SQLite 驱动。数据库默认持久化到 data/oem.sqlite，可用 OEM_DB 指向另一个本地数据库文件。

```powershell
Set-Location -LiteralPath 'D:\技术\独立站\oem-local'
node server.js
```

浏览器打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)。端口冲突时，可在启动前执行 `$env:PORT = '4174'`，再用相应端口打开。另开终端，在同目录执行 `node --test`。已安装 npm 的环境也可分别用 `npm start` 和 `npm test`。

1. 采购方在首页提交 OEM 或 ODM 询价，填写公司、邮件、品类、数量、目的地及需求。打开「本地工作台」，输入启动终端打印的 Workbench access code，也可从工作台生成演示数据。
2. 销售在工作台查看询价，发送样衣报价。通过邮件预览打开买家项目链接，确认报价后模拟付款。邮件预览用于检查买家实际会看到的内容。
3. 运营安排打样，买家在项目页确认样衣。后续大货报价应引用确认的样衣版本。
4. 销售发大货报价，买家接受后查看预付款账单。由买家提交转账参考，财务按到账流水、实际金额与币种核销。
5. 预付款到账后运营推进大货，记录质检。通过质检后收尾款，到账后录入物流信息并标记发运。买家可核对进度、账单和发运信息，确认收货后完成项目。

工作台使用启动生成的共用访问码，或使用 `OEM_STAFF_CODE` 指定本地访问码。授权后可通过选择器切换销售、跟单与质检、财务、负责人角色。英文店面导航不再链到工作台。生产环境关闭「添加示例项目」。独立账号登录还没有接上，上线前不要把 `#staff` 暴露给顾客。

## 生产环境变量

`NODE_ENV=production`（或 `OEM_PUBLIC=true`）时，缺任一项就拒绝启动，并且不会只绑定 `127.0.0.1`，也不会输出 “Local demo only”。不要把密钥写进仓库、README 或聊天。

| 变量 | 作用 |
| --- | --- |
| `OEM_PUBLIC_ORIGIN` | 站点的 `https://` 根地址。Host 必须与它一致。Stripe webhook 为该地址下的 `/api/stripe/webhook` |
| `OEM_BIND_HOST` | 监听地址，默认 `0.0.0.0`。不能是 `127.0.0.1`、`localhost` 或 `::1` |
| `STRIPE_SECRET_KEY` | 正式密钥。未同时具备下面两项时不会进入 live |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook 签名密钥 |
| `STRIPE_LIVE` | 必须为 `true`。否则即使放了正式密钥也仍是模拟，生产进程会拒绝启动 |
| `OEM_SELLER_EMAIL` | 顾客能看到的邮箱。生产环境必填，旁边有回复时间 |
| `SMTP_HOST` | 事务邮件服务器。询价、状态和付款收据都发到顾客邮箱，outbox 只作备份 |
| `SMTP_PORT` | 默认 `587`，走 STARTTLS。`465` 或 `SMTP_SECURE=true` 时直接 TLS |
| `SMTP_FROM` | 发件人。不设则用 `OEM_SELLER_EMAIL` |
| `SMTP_USER` / `SMTP_PASS` | 服务器要求认证时才设 |

可选，且未设置时页面留空或走上面的默认运费表：`OEM_SELLER_NAME`、`OEM_SELLER_CHINESE_NAME`、`OEM_SELLER_BRN`、`OEM_SELLER_ADDRESS`、`OEM_FACTORY_NAME`、`OEM_PRODUCTION_LOCATION`、`OEM_SHIP_ORIGIN`、`OEM_REPLY_WITHIN`、`OEM_SWATCH_DHL_COUNTRIES`、`OEM_SHIPPING_RATES`（国家代码=美元分）、`OEM_TAX_RATES`（国家代码=百分数）、`STRIPE_RETURN_ORIGIN`。营销脚本默认不加载。只有顾客允许营销之后，并且付款来自正式 Stripe webhook，才会使用 `META_PIXEL_ID`、`META_CAPI_TOKEN`、`GA_MEASUREMENT_ID`、`TIKTOK_PIXEL_ID`。不注入 GTM。不在这里写任何密钥样例。

## 街头服装首站与 Stripe

「Private Design Inquiry」接受客户自有设计、草图和 Tech Pack。附件可选，单份 PDF 上限 10 MB。文件保存在项目数据库中，买家凭私有项目链接下载，运营通过工作台下载，网页目录没有附件公开地址。设置 `OEM_SELLER_EMAIL` 后重启，咨询区和公司信息区会显示该邮箱，并写明回复时间（默认两个工作日，可用 `OEM_REPLY_WITHIN` 改写）。未设置时不展示占位地址。生产环境该变量为空则拒绝启动。

### 合作编号与客户查询

提交询盘或付样衣费后，项目自动获得 `FL-YYYY-MMDD-NNNN` 号。流水号按香港时间每天从 `0001` 开始，并在数据库事务中分配。旧 `OEM-…` 项目编号保留，仍可查询。确认消息模板含编号、查询入口和私有项目链接。本机为邮件预览，实际邮件和 WhatsApp 通知可在上线后另接。

官网导航及页脚的 **Track Your Project** 使用编号和原提交邮箱查询，无需账号。页面只显示已记录的项目节点、可用的报价规格以及 DHL/FedEx 官网追踪链接。金额、设计文件、内部记录和审批入口仍需独立的私有链接。后台继续沿用原有打样、寄出、验货等操作。未来的跟单功能可录入样品完成日、大货完成日及包裹预计送达，明确来源后再展示。

页面上的法定名称、中文名称、BRN 和登记地址只来自 `OEM_SELLER_NAME`、`OEM_SELLER_CHINESE_NAME`、`OEM_SELLER_BRN`、`OEM_SELLER_ADDRESS`。这些变量未设置时留空，不发布任何默认主体。仓库里没有公司注册处查册结果，不能把某一香港公司写成已经核验的签约方。工厂法定名称用 `OEM_FACTORY_NAME`，未设置就保持空白。生产地用 `OEM_PRODUCTION_LOCATION`。出货地含 Hong Kong 或香港时，运费表用香港一行，否则用中国内地一行。

**单张账单的一次性支付链接**可在财务角色打开待付账单后添加。先在香港公司的 Airwallex 后台创建与订单金额、币种一致的一次性链接，再关联到对应账单。买家在私有项目页点 **Pay this invoice with Airwallex** 打开托管支付页。财务从 Airwallex 后台核对到账后登记交易编号，网站不根据买家打开链接或返回页面自动入账。换报价前先在 Airwallex 停用旧链接，再在工作台登记停用。 [Airwallex 香港付款链接](https://www.airwallex.com/en-hk/payments/payment-links)

商城从五个 Core Silhouettes 切入。每个基型提供适用克重，选款、克重、水洗、印绣和数量档共用 `public/catalog.js`，浏览器即时显示范围，服务端再次校验并保存配置。默认 500 GSM Hoodie / Solid / Screen Print / 300 件为 **USD 19.50–23.00 / 件**。这是 EXW 估值，排除运费、关税和税费。上线前用供应商书面价表校准每档单价、颜色起订量、工艺最低费用和加价。切换基型会重置其克重，避免例如给 T 恤选 600 GSM。

| 固定价入口 | 本地可验证流程 | 上线实物验收 |
| --- | --- | --- |
| **Custom Sample Pack — USD 299，不含运费** | 买家选规格并确认定制样衣的撤回说明后去结账。运费另计。到账自动生成关联打样项目。买家补 Tech Pack，销售后续对同项目同基型 50+ 件大货报价抵扣最多 USD 299 | 核对一件实体样衣与一轮改样的实际成本、纸样归属和例外工艺。页面不写交期天数。国际快递按结账运费收取，超重先确认再发 |
| **Fabric & Wash Swatch Box — USD 59，不含运费** | 核销后进入样卡盒履约队列。负责人录入 DHL 运单号，收据可查询。结账另加已记录的运费，不写包邮 | 打一套实物再校验 18 片内容和 DHL 计费重量。建议 7 片基布、7 片不同水洗、4 片印绣或辅料。核对包装、目的国限制与承运商发票。只对有运费记录的目的地开放结账 |

`$59` 不含运费。单盒贡献要再减去样卡、包装、结账时另收的运费、支付手续费和补寄损耗。把样衣包抵扣计入同一项目毛利，避免把 $299 在打样和大货收入中算两次。上架图片是生成的示意图。首屏不再放成衣主图。目录和材质图标注为示意图。`atelier.jpg` 未放到页面上。有授权实拍之前不要把它或这些生成图说成已确认的产品照片。页面不写未获书面确认的拉链品牌、固定成分或 5–7 日交期。

### 打版交接与实物验收

买家付款后在项目中提交样衣尺码、颜色、Logo 位置、说明及可选的画稿链接。跟单确认某一版本后才可提交样衣。退回补充时填写原因，买家更新会产生新版本。交样记录同时保留规格版本，确定哪一版进入大货。

| 向打版方和物流方索取的记录 | 用于确认 |
| --- | --- |
| 五款基型各一张尺码表、主要尺寸公差、面料成分和实测克重。卫衣及针织注明水洗前后的尺寸和克重 | 对照商品规格，确认宽松程度、落肩、领口、帽兜、拉链和下摆 |
| 每款各 50/100/300/500 件的同规格裸胚价、每色 MOQ、样衣费和工艺加价，注明工艺起订及备料时间 | 校准网页预估区间和可接单组合。按同一计价口径核算大货抵扣后的毛利 |
| 18 片样卡实物和对应标识，按 `public/catalog.js` 的 7 片基布、7 片染洗和 4 片工艺核对。记录色卡批次和补货来源 | 确保首单交付包含网页展示的内容。保留一套封样供复验 |
| 样卡盒及样衣各一套封包后的重量与三边尺寸，加主要国家的 DHL 报价、附加费、预计时效和保留运单 | 页面不承诺包邮。结账运费与这里的记录分开收取。超过 0.5 kg 或出现燃油、偏远附加费时，先邮件确认再发运 |

首单内部演练从「规格已确认」记录打版起点。跟单在样衣版本中提交首件完成记录，再单独录入 DHL 运单号。买家确认样衣签收后，项目分开显示打版记录间隔和运输记录间隔。这里显示自然日，供应商的 5–7 个工作日目标按实际工作日历核对。买家确认签收与确认版型各有记录。实测有依据后再向各线路承诺时效。

### $59 样卡盒的 DHL 运费校验（2026-11-25）

按 DHL Express Worldwide 公价的 **0.5 kg 非文件**出口档比较。美国是 6 区，英国和德国是 7 区。下表是基础运费，未计燃油等附加费、关税和税费，也不是签约账号报价。美元对照用港币 7.80 及当日人民币中间价 6.7088。 [香港 DHL 2026 费率](https://www.dhl.com/discover/content/dam/hong-kong/hk-rate-and-service-guide/Service_and_Rate_Guide_hk_EN_2026.pdf) · [中国内地 DHL 2026 费率](https://mydhlplus.dhl.com/content/dam/downloads/cn/en/rate-guide/service_and_rate_guide_cn_en_2026.pdf.coredownload.pdf) · [香港金管局联系汇率](https://www.hkma.gov.hk/eng/key-functions/money/linked-exchange-rate-system/how-does-the-lers-work) · [中国外汇交易中心中间价](https://www.chinamoney.com.cn/english/bmkcpr/)

| 出货地 | 美国 | 英国／德国 |
| --- | ---: | ---: |
| 中国内地 | ¥505 ≈ $75.27 | ¥642 ≈ $95.70 |
| 香港 | HK$651 ≈ $83.46 | HK$866 ≈ $111.03 |

香港服务点的 Express Easy 是另一套公价。0.5 kg 美国 HK$578，英国／德国 HK$648，仍高于 $59。站点因此不把运费包进售价。 [香港 DHL Express Easy](https://www.dhl.com/discover/en-hk/personal-shipper/dhl-express-easy)

- **包装**应以封箱实际外尺寸和毛重核对。以 DHL 体积重除数 5000 计，24 × 18 × 5 cm 是 0.432 kg 体积重。毛重若也不超过 0.5 kg，可试报 0.5 kg 档。25 × 20 × 6 cm 是 0.6 kg，按该公价表会进 1 kg 档。 [DHL 计重规则](https://mydhl.express.dhl/content/dam/downloads/hk/en/rate-guide/service_and_rate_guide_hk_en_2026.pdf.coredownload.pdf)
- **运费上限**等于 $59 减去样卡包装、收单及汇兑、补寄损耗和目标单盒贡献。例如四项分别按 $10、$3、$4、$10 做情景估算，DHL 全包价上限就是 $32。这些成本是假设，用实际称重、揽件地、收件邮编、燃油和区域附加费替换后再决定。
- **货架设置**。样卡盒售价是 USD 59，运费另计，页面不写 DHL 包邮。默认运费是 2026-11-25 记录的 0.5 kg 公价基础运费（中国内地到美国 USD 75.27、到英国或德国 USD 95.70；香港到美国 USD 83.46、到英国或德国 USD 111.03），只含基础运费，不含燃油和偏远附加费。正式样卡结账还要落在 `OEM_SWATCH_DHL_COUNTRIES` 里，例如 `US,GB`。留空时样卡盒不提供在线结账。欧盟和英国在 `OEM_TAX_RATES` 写明增值税百分数之前不能结账，以便付款按钮前展示含税总价。美国销售税未配置时页面写明本单不代收，本店不调用税服务商。

### 珠三角打版询价顺序（2026-11-25）

以下是工厂网站公布的信息，供报价比对。当前尚未收到面向本项目的书面报价、样衣或交期确认。

| 询价对象 | 公开口径 | 首轮核对 |
| --- | --- | --- |
| Jiashun，东莞虎门 | 基型定制从 50 件/款/色起，公开列有 350–500 GSM 的抓绒与毛圈能力 | 主问 500 GSM 酸洗发泡卫衣和 300 GSM 重磅 T 恤。600 GSM 毛圈和 350–400 GSM 华夫格单独报价。 [工厂产品与能力](https://www.jiashunclothing.com/) |
| Haoyi，东莞 | 重磅卫衣通常 50–100 件/款/色，规格确认后通常 7–15 天打样 | 同一版型分别问现货面料的 5–7 日快样、定织/定染正常交期。 [重磅卫衣报价页](https://haoyiapparel.com/custom-heavyweight-hoodie) |
| Lezhou，东莞虎门 | 全定制卫衣公开从 100 件起，样衣约 7–10 天，公开有拉链卫衣和发泡印 | 用 100/300/500 件做拉链款和平口卫衣的比价，50 件仅问是否有现成版型方案。 [卫衣工艺与起订](https://www.lezhougarment.com/hoodie-manufacturer/) |

可直接发给打版方的询价正文如下。附版型草图或有权转发的成衣参考图，并为每个基型准备 M 码关键尺寸。

> 你好，我们准备做一套面向欧美潮牌的小批量 OEM/ODM 针织基型。请按**单款、单色、混尺码**报价，分别回填 50、100、300、500 件的人民币 EXW 单价、真实起订量、可选颜色、打版费及支付条件。不接的档位请写明具体限制。请将裸胚单价、水洗、印花/刺绣、辅料及包装分开。
>
> 首轮基型包括 500 GSM 纯棉毛圈落肩连帽卫衣（酸洗＋小面积发泡印）、300 GSM 精梳棉落肩 T 恤（雪花洗＋丝网印）、450/500 GSM 复古拉链连帽款（金属双头拉链或注明实用替代）、450/500 GSM 微喇卫裤（要求可与卫衣同面料同批色）、350/400 GSM 华夫格长袖（矿物染＋织唛）。卫衣请另外给 460/600 GSM、T 恤给 260/320 GSM 可用性和差价。请注明成衣克重和尺寸公差、缩水率、各工序外协情况，以及改样费。
>
> 请把预计日期分成资料确认、首样完成、可交快递和大货出厂。请另外报单套 18 片样卡的制备价、装箱三边与毛重。有 DHL 协议价的话请注明发货地、计费重、燃油及偏远费，并分开回美国、英国、德国常用邮编的 0.5 kg 和 1 kg 档。报价请写有效期。

**首样优先验证** 500 GSM 卫衣与 300 GSM T 恤各一件。实际首样日期、可接的每色 MOQ、成衣单位成本和寄样成本能对上后，再录入报价器。样衣包转大货的 PI 会附上已打样的基型和确认的样衣版本。同基型且满 50 件才自动抵扣，换基型使用单独样衣项目。

#### 把确认后的对外报价录入网站

根据书面报价和利润测算，整理**对外售价区间**，不填工厂底价或联系方式。把文件存为 UTF-8 JSON，路径填入 `OEM_PRICEBOOK_FILE` 后重启网站。配置键的顺序是 `基型ID/克重/水洗ID/Logo工艺ID/数量档`，价格用美元分。以下数字仅用于说明格式。

```json
{
  "version": "example-r1",
  "ranges": {
    "hoodie/500/solid/screen/300": [1950, 2300],
    "tee/300/acid/puff/100": [1850, 2200]
  }
}
```

支持的基型、工艺及克重与 `public/catalog.js` 共用。为供应商已能承接的具体组合建行，未确认的组合留空，网页会带着买家的选择进入人工询价。改报价时更新版本号，已经创建的订单保留原价格区间。模拟模式未指定文件时仍用内置演示价。正式收款时若没载入价表，网页只接该类人工询价。$299 样衣包金额和 $59 样卡盒金额不受该价表影响。

### Stripe Checkout 测试设置

商城两条固定价路径用 Stripe，原来人工报价项目的 Airwallex 接口仍可按后文独立配置。默认商城只是本地模拟，无需卡号。配置 `STRIPE_SECRET_KEY`（测试用 `sk_test_`）及 `STRIPE_WEBHOOK_SECRET` 后，按钮直接跳转 Stripe 托管卡片结账。不要在聊天、源代码或 Git 提交中写入密钥。使用本地 Stripe CLI 转发以下两个事件，并将 CLI 控制台的签名密钥填入进程环境。

```text
stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,charge.refunded --forward-to 127.0.0.1:4173/api/stripe/webhook
```

启动应用后从同一个浏览器、同一个本地地址登录和返回。真实部署时设 `STRIPE_RETURN_ORIGIN` 为与商店页面一致的站点根域名。系统以签名后的已付款事件为准，并校验会话、订单、币种和金额。买家回跳只打开收据，收据密钥不传给 Stripe。取消但尚未过期的会话可续付。收到过期或异步失败通知后，买家可用原规格开新会话。真实退款在 Stripe 后台操作，网站通过签名回调同步。样卡盒退款会拦截发货，样衣退款进入财务异常队列，已引用的抵扣失效时必须重新报价。沙箱跑通后再启用正式商户密钥及 `STRIPE_LIVE=true`，正式服务器、HTTPS、运输及退款条款仍按本手册后续上线门槛验收。 [Stripe Checkout 履约](https://docs.stripe.com/checkout/fulfillment?ui=full-page) · [Stripe Webhook](https://docs.stripe.com/webhooks)

## 软件和服务怎么选

| 用途 | 首版选择 | 上线安排 |
| --- | --- | --- |
| 英文官网、询价、买家项目页、工作台 | 项目中的 HTML、CSS、JavaScript 与 Node 服务 | 保留同一应用，继续迭代询价、报价和生产工作流。网站内容维护量增加时，可另用 WordPress 管理营销页 |
| 项目、报价、账单、付款、审计 | SQLite 和 Node 内置 `node:sqlite` | 本地用 SQLite。正式环境迁 PostgreSQL，并保留数据库唯一约束和事务状态更新 |
| 企业邮箱 | 本地邮件预览 | 接事务邮件 SMTP/API，配置 SPF、DKIM、DMARC，并监控退信 |
| Tech Pack、样衣与质检文件 | 以需求记录或附件链接交接 | 私有对象存储、客户限时下载、访问控制和按项目归档 |
| 刷卡、银行转账 | 店面样衣包和样卡盒走 Stripe。公网不提供模拟转账或 Airwallex 沙箱付款。大货只保留询价 | 生产进程只在正式 Stripe 就绪时启动。大货款项不在这个网站上收 |

当前使用的开源基础组件是 [Node.js GitHub](https://github.com/nodejs/node) 和 [SQLite 官方源码镜像](https://github.com/sqlite/sqlite)。如果未来要经营标准款货架、自助下单和发货，可评估 [WordPress GitHub](https://github.com/WordPress/WordPress) 与 [WooCommerce GitHub](https://github.com/woocommerce/woocommerce)。WooCommerce 后台可以按一张订单一笔收款处理，也可作为转型时的方案。托管收银台与银行通道由支付服务商提供，按商户合同计费。 [Node SQLite 文档](https://nodejs.org/docs/latest-v24.x/api/sqlite.html) · [WooCommerce 订单付款文档](https://woocommerce.com/document/managing-orders/paying-for-orders/)

## 正式支付怎么接

1. **如果已有 Airwallex Global Account**，到后台确认是否启用 `Payments / Online Payments`，以及公司可用的国家、交易币种、结算币种和渠道。本地版可用后端为打样账单创建 PaymentIntent，浏览器通过 Airwallex.js 跳转到托管页面。支持香港注册企业申请付款产品，开通和额度以商户审批为准。 [Airwallex 在线收款开通](https://help.airwallex.com/hc/en-gb/articles/900006304303-How-do-I-get-access-to-Airwallex-s-Payments-product) · [托管收银台与 JS SDK](https://www.airwallex.com/docs/payments/online-payments/hosted-payment-page)
2. **如果现有账户只收银行汇款**，大货预付款和尾款可先通过确认的 PI 收款。打样若需要刷卡，可让香港签约公司申请 Airwallex 或 Stripe，选一家获批且结算路径适合的服务商。Stripe 实现使用 Checkout Sessions，由后端生成支付链接并用 webhook 核销。结算账户是否可用按对应账户的注册地区、币种和服务商审核确定。 [Stripe 支持地区](https://stripe.com/global) · [Stripe 香港商户要求](https://support.stripe.com/questions/requirements-for-hong-kong-based-businesses) · [Stripe Checkout 核销](https://docs.stripe.com/checkout/fulfillment?ui=full-page)
3. **推荐首发分工**是打样费刷卡，大货预付款和尾款通过企业账户汇款。大货首笔款项走双方签署的 PI，列明收款主体、币种、账单号及汇款附言。财务按银行流水核对净到账金额、币种和交易编号，少付、币种错误、重复到账或付款人不一致时进入人工处理。财务同时记录银行卡收单的手续费、汇兑、退款与最终结算。 [Airwallex Global Account 收款范围](https://help.airwallex.com/hc/en-gb/articles/900001759623-Which-currencies-can-I-get-a-Global-Account-in-and-what-payments-can-I-receive)

银行受益人和模拟付款指引可通过 `OEM_BANK_BENEFICIARY` 与 `OEM_BANK_INSTRUCTIONS` 设置。它们出现在已有大货账单的私有项目页。演示请使用虚构收款资料。

`public/atelier.jpg` 记为 [Collab Media / Unsplash](https://unsplash.com/photos/a-woman-using-a-sewing-machine-to-sew-clothes-upKXvfgKABY)，当前页面不引用它。核对授权之前不要放上页面。

### 启用 Airwallex 沙箱

默认 `AIRWALLEX_MODE=mock`。如需验证 Airwallex 测试账户，使用同一个 PowerShell 会话设置下列环境变量，再启动服务。凭证只放在本地进程环境，配置值使用沙箱账号对应的值。

| 环境变量 | 来源或用途 |
| --- | --- |
| `AIRWALLEX_MODE` | 设置为 `sandbox` |
| `AIRWALLEX_CLIENT_ID` 和 `AIRWALLEX_API_KEY` | Airwallex 沙箱 API 凭证 |
| `AIRWALLEX_ACCOUNT_ID` | 沙箱商户账号标识，Webhook 校验用 |
| `AIRWALLEX_WEBHOOK_SECRET` | 沙箱 Webhook 专用签名密钥 |
| `AIRWALLEX_RETURN_URL` | 可选的 HTTPS 返回地址。付款确认以 Webhook 为准 |

此版本调用 Airwallex 沙箱地址。每张打样发票的 ID 同时用于 `merchant_order_id` 和 `request_id`，重复请求复用同一个 PaymentIntent。沙箱 Webhook 订阅 `payment_intent.succeeded`，回调为 `POST /api/airwallex/webhook`。外部回调需要可达的 HTTPS 入口。做远端联调时，用测试网关只转发该回调路径，并将上游 Host 设置为本地服务的 `127.0.0.1:<端口>`。含买家或内部工作台的测试应用继续在本机访问。沙箱接口实现已交付，真实 Airwallex 测试账号的交易与回调需用实际凭证联调。 [Airwallex 沙箱](https://www.airwallex.com/docs/developer-tools/sandbox-environment) · [付款通知](https://www.airwallex.com/docs/payments/reference/payments-webhooks)

### Webhook 与到账一致性

生产接入建议以账单为单位创建支付会话。金额由服务端读取确认的报价版本，以最小货币单位保存。记录账单号、项目编号、环境、支付服务商的会话及交易 ID。支付重试复用幂等键，报价变更后作废旧账单及可取消的支付链接并生成新账单。

回调端点读取原始请求体，用相应服务商的密钥和签名规则验签。验签后按服务商及事件 ID 去重，核对会话、币种、金额、账单状态，再在数据库事务中写付款事件和状态。对重复、并发或乱序事件保持同一结果。Airwallex 等待 `payment_intent.succeeded`，Stripe 在 Checkout 事件后核查已支付状态，并处理异步付款成功或失败。返回页可显示处理中，刷新时读取服务器的账单状态。退款与争议要进审核和对账队列。将客户完成付款与收单资金完成结算分别记录。 [Stripe Webhook 文档](https://docs.stripe.com/webhooks) · [Airwallex Webhook 文档](https://www.airwallex.com/docs/developer-tools/webhooks/listen-for-webhook-events) · [Airwallex 付款状态](https://www.airwallex.com/docs/payments/reference/payment-statuses)

## 香港公司怎样建立可核验的信任

- **官网和 PI 显示同一签约主体。** 在页脚和 Company Verification 页面填真实英文法定名称、适用的中文名称、BRN、登记地址与企业域名邮箱。可在本地通过 `OEM_SELLER_NAME`、`OEM_SELLER_BRN`、`OEM_SELLER_ADDRESS`、`OEM_SELLER_EMAIL`、`OEM_PRODUCTION_LOCATION`、`OEM_BANK_BENEFICIARY` 演练配置。给买家香港公司注册处查册入口，说明可用法定名称或 BRN 查询。付款前让客户核对报价抬头和受益人。品牌名不同的情况下，写清品牌由哪家法定公司运营。 [香港公司注册处电子查册](https://www.cr.gov.hk/en/electronic/e-servicesportal/e-search.htm) · [香港税务局商业登记文件](https://www.ird.gov.hk/eng/tax/bre_brd.htm)
- **披露合同主体、生产地和出口安排。** 如果由香港公司签约和收款、其他地点打样生产，就在公司页和报价写清实际角色。注册证和商业登记证可用适合公开的版本供客户验证，涉及个人信息的材料按需私下提供。若具备可核验的工厂认证、测试报告或审厂记录，再展示实际覆盖范围、出具方及凭证。登记信息、付款服务商核验、工厂能力和产品检测应各自提供相应证据。
- **让采购能在预付款前完成尽调。** 提供获准展示的样衣细节、真实 MOQ 和交期口径、视频看厂或第三方验货安排，说明如何确认样衣、处理改版、回传照片和反馈质量争议。完整收款账户只写在确认的 PI 或登录后页面。变更受益人或汇款资料时，用原有联系方式独立复核。

## 从报价到交付的业务规则

| 节点 | 留档内容 | 推进条件 |
| --- | --- | --- |
| 询价与打样报价 | 客户、项目编号、规格、数量、目标交期、样衣费用、修改次数与运费 | 客户确认报价，打样费到账 |
| 样衣开发与确认 | 样衣版本、修改意见、确认人和时间 | 最新确认版本作为大货报价与生产依据 |
| 大货与预付款 | 数量及分色分码、单价、费项、抵扣约定、交期、Incoterms 版本和指定地点 | 双方确认报价且预付款达到约定金额 |
| 生产与质检 | 排产、材料及规格、验货报告、不合格返工记录 | 质检达到双方约定，尾款发出 |
| 结款与发运 | 已收款、余额、装箱单、提单或追踪号 | 尾款足额到账并通过放货检查 |

正式流程可以用一笔 **USD 5,000** 大货练习对账。若报价约定样衣费 USD 150 从大货抵扣，预付款按大货合同额的 30% 单独计 USD 1,500，则在无额外费项时尾款为 USD 3,350。模拟版在大货报价中单独录入样衣费抵扣额和预付款，由系统计算尾款。实际项目的抵扣时点、取消与退款、额外打样费、运费变化和争议处理按确认版本逐项约定。

## 从模拟到正式上线

1. **本地模拟**验证标准成单，以及未付预付款无法排产、未通过质检或未收齐尾款无法放货。记录失败付款重试和本地数据重启后是否保留。
2. **支付沙箱**用服务商测试商户和独立密钥，验证成功、失败、取消、异步完成、签名错误、重复及乱序通知、少付或币种错误、退款。Stripe 可用 CLI 转发测试事件。Airwallex 用其测试账户和独立 webhook 配置。 [Stripe 本地监听](https://docs.stripe.com/webhooks#local-listener) · [Airwallex 沙箱文档](https://www.airwallex.com/docs/developer-tools/sandbox-environment)
3. **上线前**只填已经核验、且与 Stripe 进件一致的法定名称、地址、BRN 和邮箱。不要依赖仓库里的默认公司。启用域名 HTTPS、真实登录、SMTP、私有文件访问、服务器端密钥管理和数据库备份。模拟付款留在非生产进程。上架图仍是生成示意图，主图已从首屏撤下；有授权实拍之前不要把它们说成产品照片。
4. **真实小额验收**用获批的正式账户完成一笔可追踪的打样付款及退款，核对网站记录、收款商交易、手续费和结算流水。再用同一项目编号验证大货银行转账核销，确认受益人与 PI 一致后开放收款。
