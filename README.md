# 🛍️ Big Bazar Baraiyarhat — Full-Stack E-Commerce & Omnichannel Management Platform

[![Live Storefront](https://img.shields.io/badge/Live%20Store-onlinebigbazar.com-ce112d?style=for-the-badge&logo=googlechrome&logoColor=white)](https://onlinebigbazar.com)
[![React](https://img.shields.io/badge/React_18.3-20232A?style=for-the-badge&logo=react&logoColor=61DAFB)](https://reactjs.org/)
[![Vite](https://img.shields.io/badge/Vite_6.4-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vitejs.dev/)
[![Hono.js](https://img.shields.io/badge/Hono_API-E36002?style=for-the-badge&logo=hono&logoColor=white)](https://hono.dev/)
[![MySQL](https://img.shields.io/badge/Hostinger_MySQL-4479A1?style=for-the-badge&logo=mysql&logoColor=white)](https://www.mysql.com/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)

A high-performance, mobile-first, enterprise-grade e-commerce storefront and admin operations platform engineered specifically for **Big Bazar Baraiyarhat** (Flagship showroom located at Jomidar Plaza, 2nd Floor, Baraiyarhat, Mirsarai, Chattogram).

Built with **React 18**, **Vite**, **Tailwind CSS**, and a **Hono.js REST API** hosted on **Hostinger Node.js** backed by **Hostinger MySQL**, this application delivers sub-second page loads, automated inventory synchronization, real-time live cart recovery, and a seamless bilingual shopping experience tailored for Bangladesh.

---

## 📑 Table of Contents

- [🌟 System Highlights](#-system-highlights)
- [🛒 Storefront Capabilities](#-storefront-capabilities)
- [🛡️ Admin Operations Suite](#️-admin-operations-suite)
- [🏗️ Architectural Overview](#️-architectural-overview)
- [🛠️ Technology Stack](#️-technology-stack)
- [📁 Repository Structure](#-repository-structure)
- [⚙️ Local Development Setup](#️-local-development-setup)
- [🔐 Environment Variables](#-environment-variables)
- [🚢 Production Deployment (Hostinger)](#-production-deployment-hostinger)
- [📄 License](#-license)

---

## 🌟 System Highlights

- **Bilingual Experience (বাংলা / English):** Complete language toggle spanning the catalog, filters, navigation, checkout, and informational pages.
- **Fixed-Price Transparency:** Designed around Big Bazar's core philosophy of honest, transparent fixed pricing without uncomfortable bargaining.
- **Hyperlocal & Nationwide Delivery Logic:** Automated shipping fee engine with free home delivery across Mirsarai Upazila, dedicated Chattogram rates, and standard COD for all 64 districts.
- **Live Carts & Abandoned Checkout Recovery:** Real-time tracking of visitor bag contents and unfinished checkout sessions with 1-click WhatsApp message generation and manual order conversion.
- **Transactional Stock Integrity:** Automated inventory restoration using `SELECT ... FOR UPDATE` row-level locks on cancelled or deleted orders to completely eliminate stock discrepancy race conditions.

---

## 🛒 Storefront Capabilities

### ⚡ Performance & Browsing
* **Route-Level Code Splitting:** Powered by `React.lazy()` & dynamic chunks for fast initial load times on mobile 4G networks.
* **Smart Filter & Search Engine:** Instant keyword search with category, subcategory, price, color, and size filters.
* **Variant Engine & Swatches:** Color swatches with hex mapping, photo gallery switching by selected color, and variant-level SKU and stock awareness.
* **Embedded Video Showcase:** Supports product presentation clips and reels for bridal sarees, party dresses, and premium panjabis.

### 🛍️ Cart & Checkout Flow
* **Interactive Cart Drawer:** Slide-out drawer with instantaneous quantity increment, decrement, and item removal.
* **Single & Multi-Item Checkout:** Supports both multi-item bag checkouts and instant "Buy Now" direct purchases.
* **Automated Geographic Selector:** District and Upazila cascaded selector covering all divisions, districts, and thanas of Bangladesh.
* **Dual Payment Methods:**
  - **Cash on Delivery (COD)** with advance fee requirements for exclusive bridal collections.
  - **bKash Send Money** with sender number validation and copy-to-clipboard transaction reference.
* **Gift Order Support:** Option to send gift parcels with dedicated recipient delivery name, phone, and address.
* **Order Tracking Timeline:** Self-service tracking portal (`/orders/track`) via customer phone number or 6-digit track code.
* **Conversational Shopping Assistant:** Interactive floating AI assistant offering product guidance and instant answers to common delivery questions.

---

## 🛡️ Admin Operations Suite

### 📦 Catalog & Inventory Management
* **Rich Product Editor:** Full support for title, description, category, subcategory, video embeds, flash sales, tags, and multi-image uploads (Cloudinary).
* **Variant Stock Controls:** Granular stock quantity definition per size and color variant with auto-indexing.
* **Client-Side Image Compressor:** Integrated browser-side image optimizer with presets (`product`, `banner`, `avatar`) to minimize bandwidth usage.

### 📋 Order Lifecycle & Fulfillment
* **Status Pipeline:** Seamlessly process orders across `Pending` ➔ `Confirmed` ➔ `Shipped` ➔ `Delivered` ➔ `Cancelled`.
* **Courier Integration (Steadfast):** Direct Steadfast API integration for parcel booking, delivery tracking, balance checks, and fraud screening.
* **Order Risk Scoring:** Automated fraud detection evaluating Bangladeshi phone syntax, address gibberish detection, and previous order cancellation history.
* **Transactional Stock Recovery:** Cancelling or deleting an order automatically restores product variant quantities in MySQL within a single database transaction.

### 🛒 Live Carts & Checkouts Dashboard
* **Real-Time Visitor Tracking:** Live view of shoppers actively adding items to cart or filling checkout details.
* **Structured Status Filters:**
  - `Live Active`: All real-time active bag and checkout sessions.
  - `In Checkout`: Shoppers currently filling billing/delivery details.
  - `In Cart`: Shoppers with products added to bag.
  - `Ready to Convert`: Shoppers with name, phone, and address complete.
  - `Follow-up`: Abandoned sessions idle for 30+ minutes.
  - `Converted`: History of sessions that placed an order.
* **1-Click Conversion:** Turn any abandoned session into a confirmed order with one click.
* **WhatsApp Follow-up Button:** Generates a personalized Bengali recovery message (`wa.me`) referencing the customer's name and cart items.

### 🎨 Dynamic Storefront Customizer
* **Hero & Banner Sliders:** Manage desktop, tablet, and mobile hero banners with live preview.
* **Notice Ticker & Announcements:** Publish real-time scrolling announcement bars across the top of the storefront.
* **Wedding & Seasonal Lounge:** Dedicated controls for wedding highlights and promotional banners.
* **Category Taxonomy Editor:** Create, reorder, and assign cover photos to subcategories dynamically.

---

## 🏗️ Architectural Overview

```
┌────────────────────────────────────────────────────────┐
│                   Client Browser                       │
│      (React 18 + Vite + Tailwind CSS + Framer Motion)  │
└───────────────────────────┬────────────────────────────┘
                            │ HTTPS (same-origin /api)
┌───────────────────────────▼────────────────────────────┐
│              Hostinger — Node.js Server                │
│                     (server.js)                        │
│  ├── Static File Server (dist/ Vite Production Build)  │
│  ├── Hono.js REST API (functions/api/[[path]].js)      │
│  │   ├── JWT Auth & Role-Based Access (Admin/Customer) │
│  │   ├── Rate Limiting & Input Sanitization            │
│  │   ├── Shopper Activity & Real-Time Cart Tracker     │
│  │   ├── Order Risk Scoring Engine                     │
│  │   └── Transactional Inventory Lock Manager          │
│  └── Background Dispatcher (SMTP Email Alerts)         │
└───────────────────────────┬────────────────────────────┘
                            │ TCP Connection Pool (mysql2)
┌───────────────────────────▼────────────────────────────┐
│              Hostinger MySQL Database                  │
│               (functions/api/db.js)                    │
│  ├── products & product_variants                       │
│  ├── orders & order_items                              │
│  ├── shopper_sessions (live carts & checkouts)         │
│  ├── site_settings & category_taxonomies               │
│  └── users & admin_credentials                         │
└────────────────────────────────────────────────────────┘
```

---

## 🛠️ Technology Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend Framework** | React 18.3, React Router v6 | UI rendering, declarative routing, and state management |
| **Build Tool** | Vite 6.4 | Rapid HMR development and optimized production bundling |
| **Styling** | Tailwind CSS, PostCSS | Utility-first responsive design, dark/light theme tokens |
| **Motion & Icons** | Framer Motion, Lucide React | Hardware-accelerated drawer animations and iconography |
| **Backend Framework** | Hono.js (`@hono/node-server`) | Ultra-lightweight, high-throughput REST API runtime |
| **Server Runtime** | Node.js (v18+) via `server.js` | Production server serving API and static frontend |
| **Database** | Hostinger MySQL | Relational data storage with `mysql2` connection pooling |
| **Authentication** | JWT (`jose` / Web Crypto standards) | Secure stateless authentication for admins and customers |
| **Media Management** | Cloudinary API | Media delivery and optimized WebP responsive images |
| **External Integrations** | Steadfast Courier API, Nodemailer | Automated logistics booking and transactional notifications |

---

## 📁 Repository Structure

```
big-bazar-sheet/
├── server.js                      # Production Node.js entry point (API + static SPA)
├── functions/
│   └── api/
│       ├── [[path]].js            # Complete Hono.js REST API endpoints
│       ├── db.js                  # Singleton MySQL connection pool (getDb)
│       ├── steadfast.js           # Steadfast courier API integration
│       ├── assistant-query.js     # AI shopping assistant query parser
│       ├── product-assist.js      # Product copy generator & assistant
│       └── webPush.js             # Web push notification service
├── src/
│   ├── api/
│   │   └── client.js              # Frontend API client & token storage
│   ├── components/
│   │   ├── admin/                 # Admin shoppers, reports, and controls
│   │   ├── layout/                # Navbar, Footer, StickyBanner, CustomerMenu
│   │   ├── modals/                # ProductModal, CartDrawer, ConfirmationModal
│   │   └── sliders/               # HeroSlider, CategorySlider, BannerSlider
│   ├── contexts/
│   │   ├── CartContext.jsx        # Cart state, localStorage sync & activity dispatch
│   │   ├── AuthContext.jsx        # Customer & admin auth session state
│   │   └── LanguageContext.jsx    # Bilingual translation provider
│   ├── data/
│   │   ├── bdLocations.js         # 64 Bangladesh districts & shipping charge rules
│   │   └── categories.js          # Default category & subcategory taxonomy
│   ├── pages/
│   │   ├── Home.jsx               # Storefront homepage
│   │   ├── Products.jsx           # Filterable product catalog
│   │   ├── ProductDetails.jsx     # Detail view with variant selection
│   │   ├── Checkout.jsx           # Multi-step checkout & payment
│   │   ├── AboutUs.jsx            # Brand story, showroom details & showcase
│   │   ├── Admin.jsx              # Backoffice administration dashboard
│   │   └── OrderConfirmation.jsx  # Post-purchase receipt & instructions
│   └── utils/
│       ├── shopperActivity.js     # Debounced live cart & checkout tracker
│       ├── imageCompressor.js     # In-browser image compressor
│       └── media.js               # Cloudinary responsive URL optimizer
├── public/                        # Static assets (favicons, logos, placeholders)
├── scripts/                       # Migration and maintenance SQL scripts
└── vite.config.ts                 # Vite bundler and development proxy config
```

---

## ⚙️ Local Development Setup

### Prerequisites
- **Node.js**: `v18.0.0` or higher
- **npm**: `v9.0.0` or higher
- **MySQL Database**: Hostinger MySQL credentials or a local MySQL 8.0 instance

### 1. Clone the Repository
```bash
git clone https://github.com/zihad2003/bigbazar-Products-Price-List.git
cd big-bazar-sheet
```

### 2. Install Dependencies
```bash
npm install
```

### 3. Configure Environment Variables
Create a `.env` file in the project root:
```env
# Hostinger MySQL Database
DATABASE_URL=mysql://username:password@host:3306/database_name

# Security
JWT_SECRET=your-super-secret-jwt-key-min-32-chars

# Email Service (Optional for order notifications)
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-gmail-app-password
```

### 4. Run Development Servers
```bash
# Terminal 1: Run the backend API server
node server.js

# Terminal 2: Run the Vite frontend with Hot Module Replacement (HMR)
npm run dev
```

Visit `http://localhost:5173` to explore the storefront.

---

## 🔐 Environment Variables

| Variable | Description | Example / Default |
| :--- | :--- | :--- |
| `DATABASE_URL` | Full MySQL connection URI | `mysql://user:pass@host:3306/db` |
| `DB_HOST` | MySQL hostname (alternative to URL) | `127.0.0.1` |
| `DB_PORT` | MySQL port | `3306` |
| `DB_USER` | MySQL database username | `u123456789_user` |
| `DB_PASSWORD` | MySQL database password | `SuperSecretPassword` |
| `DB_NAME` | MySQL database name | `u123456789_bigbazar` |
| `JWT_SECRET` | Secret key for signing and verifying JWT tokens | `min-32-character-random-string` |
| `SUPERADMIN_EMAILS` | Comma-separated list of superadmin emails | `owner@bigbazar.com` |
| `SMTP_HOST` | Outgoing SMTP mail server | `smtp.gmail.com` |
| `SMTP_PORT` | Outgoing SMTP port | `587` |
| `SMTP_USER` | SMTP username | `notifications@onlinebigbazar.com` |
| `SMTP_PASS` | SMTP application password | `app-specific-password` |

---

## 🚢 Production Deployment (Hostinger)

The application is deployed on **Hostinger Node.js** hosting:

1. **Build Frontend**:
   ```bash
   npm run build
   ```
   This compiles the SPA into optimized static files inside `dist/`.
2. **Server Execution**:
   `server.js` serves the Hono API routes at `/api/*` and serves static frontend assets from `dist/` with SPA fallback routing for all other paths.
3. **Deploy from GitHub**:
   - Push code to `main`.
   - Pull latest `main` via Hostinger Git Deployment.
   - Restart the Node.js application in the Hostinger panel.

---

## 📄 License

Proprietary Software. Developed and maintained exclusively for **Big Bazar Baraiyarhat**. All rights reserved.
