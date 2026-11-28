import os
import sys
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE

def create_minimalist_presentation():
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank_layout = prs.slide_layouts[6]

    # Typography
    FONT_HEADER = "Segoe UI"
    FONT_BODY = "Segoe UI"

    # Minimalist High-Contrast Palette
    NAVY = RGBColor(15, 23, 42)        # #0F172A - Deep Primary Dark
    BLUE = RGBColor(37, 99, 235)       # #2563EB - Accent Blue
    EMERALD = RGBColor(16, 185, 129)   # #10B981 - Accent Emerald
    AMBER = RGBColor(245, 158, 11)     # #F59E0B - Highlight Amber
    PURPLE = RGBColor(124, 58, 237)    # #7C3AED - Accent Purple
    
    SLATE_BG = RGBColor(248, 250, 252) # #F8FAFC - Clean Off-white
    WHITE = RGBColor(255, 255, 255)
    
    TEXT_DARK = RGBColor(15, 23, 42)
    TEXT_MUTED = RGBColor(71, 85, 105)
    BORDER_LIGHT = RGBColor(226, 232, 240)
    
    CARD_BLUE_BG = RGBColor(239, 246, 255)
    CARD_GREEN_BG = RGBColor(236, 253, 245)

    def set_slide_background(slide, color):
        background = slide.background
        fill = background.fill
        fill.solid()
        fill.fore_color.rgb = color

    def add_header(slide, title_text, subtitle_text="SMART INDIA HACKATHON 2026"):
        header_box = slide.shapes.add_textbox(Inches(0.8), Inches(0.4), Inches(11.733), Inches(0.95))
        tf = header_box.text_frame
        tf.word_wrap = True
        tf.margin_left = tf.margin_top = tf.margin_right = tf.margin_bottom = 0
        
        p0 = tf.paragraphs[0]
        p0.text = subtitle_text.upper()
        p0.font.name = FONT_HEADER
        p0.font.size = Pt(10)
        p0.font.bold = True
        p0.font.color.rgb = BLUE

        p1 = tf.add_paragraph()
        p1.text = title_text
        p1.font.name = FONT_HEADER
        p1.font.size = Pt(26)
        p1.font.bold = True
        p1.font.color.rgb = NAVY

        # Subtle divider
        line = slide.shapes.add_shape(
            MSO_SHAPE.RECTANGLE,
            Inches(0.8), Inches(1.35), Inches(11.733), Inches(0.02)
        )
        line.fill.solid()
        line.fill.fore_color.rgb = BORDER_LIGHT
        line.line.fill.background()

    def add_card(slide, left, top, width, height, bg_color=WHITE, border_color=BORDER_LIGHT):
        shape = slide.shapes.add_shape(
            MSO_SHAPE.ROUNDED_RECTANGLE,
            Inches(left), Inches(top), Inches(width), Inches(height)
        )
        shape.fill.solid()
        shape.fill.fore_color.rgb = bg_color
        if border_color:
            shape.line.color.rgb = border_color
            shape.line.width = Pt(1.2)
        else:
            shape.line.fill.background()
        return shape

    def add_accent_card(slide, left, top, width, height, bg_color=WHITE, accent_color=BLUE):
        card = add_card(slide, left, top, width, height, bg_color, BORDER_LIGHT)
        strip = slide.shapes.add_shape(
            MSO_SHAPE.ROUNDED_RECTANGLE,
            Inches(left), Inches(top), Inches(0.12), Inches(height)
        )
        strip.fill.solid()
        strip.fill.fore_color.rgb = accent_color
        strip.line.fill.background()
        return card

    # ====================================================
    # SLIDE 1: Title Cover (Minimalist Hero)
    # ====================================================
    slide1 = prs.slides.add_slide(blank_layout)
    set_slide_background(slide1, NAVY)

    tb1 = slide1.shapes.add_textbox(Inches(1.0), Inches(1.8), Inches(11.333), Inches(4.5))
    tf1 = tb1.text_frame
    tf1.word_wrap = True

    p0 = tf1.paragraphs[0]
    p0.text = "SMART INDIA HACKATHON 2026"
    p0.font.name = FONT_HEADER
    p0.font.size = Pt(14)
    p0.font.bold = True
    p0.font.color.rgb = BLUE
    p0.space_after = Pt(15)

    p1 = tf1.add_paragraph()
    p1.text = "PrintATM"
    p1.font.name = FONT_HEADER
    p1.font.size = Pt(64)
    p1.font.bold = True
    p1.font.color.rgb = WHITE

    p2 = tf1.add_paragraph()
    p2.text = "24/7 Touchless Self-Service Printing Kiosk"
    p2.font.name = FONT_BODY
    p2.font.size = Pt(22)
    p2.font.color.rgb = RGBColor(203, 213, 225)
    p2.space_after = Pt(35)

    p3 = tf1.add_paragraph()
    p3.text = "⚡ Zero-App QR Upload   |   💳 Dynamic UPI Pay   |   🖨️ Cloud Printer Bridge"
    p3.font.name = FONT_HEADER
    p3.font.size = Pt(15)
    p3.font.bold = True
    p3.font.color.rgb = EMERALD

    # ====================================================
    # SLIDE 2: Problem Statement (4 Concise Cards)
    # ====================================================
    slide2 = prs.slides.add_slide(blank_layout)
    set_slide_background(slide2, SLATE_BG)
    add_header(slide2, "Key Pain Points in Document Printing", "THE PROBLEM")

    problems = [
        ("⏳ Long Queues & Shop Closure", AMBER, [
            "Campus rush during submission deadlines.",
            "Shops closed at night, weekends & holidays.",
            "No 24/7 self-service option available."
        ]),
        ("🔒 USB Malware & Privacy Leaks", PURPLE, [
            "Plugging personal pendrives into infected PCs.",
            "Logging into WhatsApp Web on public desktops.",
            "Documents saved on shop hard drives."
        ]),
        ("👨‍💼 High Labor Dependency", BLUE, [
            "Requires dedicated operators to take files.",
            "High labor & shop rental overhead.",
            "Manual settings selection prone to errors."
        ]),
        ("💸 Billing Friction & Cash Issues", EMERALD, [
            "Manual page counting causes billing disputes.",
            "Cash change issues for small amounts.",
            "No instant digital payment receipts."
        ])
    ]

    for i, (title, color, bullets) in enumerate(problems):
        col = i % 2
        row = i // 2
        left = 0.8 + col * 5.9
        top = 1.6 + row * 2.6

        add_accent_card(slide2, left, top, 5.7, 2.35, WHITE, color)
        tb = slide2.shapes.add_textbox(Inches(left + 0.3), Inches(top + 0.2), Inches(5.2), Inches(1.9))
        tf = tb.text_frame
        tf.word_wrap = True

        p1 = tf.paragraphs[0]
        p1.text = title
        p1.font.name = FONT_HEADER
        p1.font.size = Pt(17)
        p1.font.bold = True
        p1.font.color.rgb = NAVY
        p1.space_after = Pt(8)

        for b in bullets:
            pb = tf.add_paragraph()
            pb.text = "• " + b
            pb.font.name = FONT_BODY
            pb.font.size = Pt(13)
            pb.font.color.rgb = TEXT_MUTED
            pb.space_after = Pt(4)

    # ====================================================
    # SLIDE 3: Proposed Solution (3 Clean Action Pillars)
    # ====================================================
    slide3 = prs.slides.add_slide(blank_layout)
    set_slide_background(slide3, SLATE_BG)
    add_header(slide3, "The PrintATM Self-Service Ecosystem", "PROPOSED SOLUTION")

    solutions = [
        ("📱 1. Scan & Upload", BLUE, [
            "Scan QR using phone camera.",
            "No app download required.",
            "Upload PDF, DOCX, PPTX, Images.",
            "Header-level instant page parsing."
        ]),
        ("💳 2. Configure & Pay UPI", EMERALD, [
            "Select B&W vs Color & Duplex.",
            "Set page ranges & copies.",
            "Real-time instant price engine.",
            "Dynamic UPI QR auto-verification."
        ]),
        ("🖨️ 3. Print & Auto-Reset", PURPLE, [
            "Cloud Bridge spools to printer.",
            "Supports Brother, HP, Canon, Epson.",
            "Prints collected within seconds.",
            "25s auto-reset & data purge."
        ])
    ]

    for i, (title, color, bullets) in enumerate(solutions):
        left = 0.8 + i * 3.95
        top = 1.6
        add_card(slide3, left, top, 3.75, 5.3, WHITE, BORDER_LIGHT)

        # Top Accent Header Bar
        bar = slide3.shapes.add_shape(
            MSO_SHAPE.RECTANGLE,
            Inches(left), Inches(top), Inches(3.75), Inches(0.12)
        )
        bar.fill.solid()
        bar.fill.fore_color.rgb = color
        bar.line.fill.background()

        tb = slide3.shapes.add_textbox(Inches(left + 0.2), Inches(top + 0.3), Inches(3.35), Inches(4.7))
        tf = tb.text_frame
        tf.word_wrap = True

        p1 = tf.paragraphs[0]
        p1.text = title
        p1.font.name = FONT_HEADER
        p1.font.size = Pt(18)
        p1.font.bold = True
        p1.font.color.rgb = NAVY
        p1.space_after = Pt(14)

        for b in bullets:
            pb = tf.add_paragraph()
            pb.text = "• " + b
            pb.font.name = FONT_BODY
            pb.font.size = Pt(13)
            pb.font.color.rgb = TEXT_MUTED
            pb.space_after = Pt(8)

    # ====================================================
    # SLIDE 4: Architecture & Workflow (Process Flow + Stack)
    # ====================================================
    slide4 = prs.slides.add_slide(blank_layout)
    set_slide_background(slide4, SLATE_BG)
    add_header(slide4, "End-to-End Workflow & Tech Stack", "SYSTEM ARCHITECTURE")

    # Workflow Steps
    steps = [
        ("Step 1: SCAN", "Phone camera scans QR code"),
        ("Step 2: PARSE", "Instant page & layout analysis"),
        ("Step 3: PAY", "Dynamic UPI QR confirmation"),
        ("Step 4: PRINT", "Hardware spools & auto-wipes")
    ]

    for i, (st, sd) in enumerate(steps):
        left = 0.8 + i * 2.95
        top = 1.6
        add_card(slide4, left, top, 2.75, 1.8, CARD_BLUE_BG, BLUE)

        tb = slide4.shapes.add_textbox(Inches(left + 0.15), Inches(top + 0.2), Inches(2.45), Inches(1.4))
        tf = tb.text_frame
        tf.word_wrap = True

        p1 = tf.paragraphs[0]
        p1.text = st
        p1.font.name = FONT_HEADER
        p1.font.size = Pt(15)
        p1.font.bold = True
        p1.font.color.rgb = BLUE
        p1.space_after = Pt(4)

        p2 = tf.add_paragraph()
        p2.text = sd
        p2.font.name = FONT_BODY
        p2.font.size = Pt(12)
        p2.font.color.rgb = NAVY

    # Tech Stack Box
    add_card(slide4, 0.8, 3.65, 11.733, 3.25, NAVY, None)
    tb_t = slide4.shapes.add_textbox(Inches(1.0), Inches(3.85), Inches(11.333), Inches(2.9))
    tf_t = tb_t.text_frame
    tf_t.word_wrap = True

    p_title = tf_t.paragraphs[0]
    p_title.text = "🏗️ CORE TECH STACK"
    p_title.font.name = FONT_HEADER
    p_title.font.size = Pt(16)
    p_title.font.bold = True
    p_title.font.color.rgb = EMERALD
    p_title.space_after = Pt(12)

    stack_items = [
        ("Frontend UI", "React 18, TypeScript, Vite, Tailwind CSS (Mobile Web + Kiosk Display)"),
        ("Backend & DB", "Node.js, Express, Prisma ORM, SQLite (local cache) + PostgreSQL (SaaS)"),
        ("Document Engine", "pdfjs-dist (PDF geometry), AdmZip (DOCX/PPTX XML page inspector)"),
        ("Printer Driver", "Cloud Printer Bridge + PowerShell Spooler / CUPS (Brother, HP, Canon)")
    ]

    for cat, val in stack_items:
        p = tf_t.add_paragraph()
        p.text = f"• {cat}:  {val}"
        p.font.name = FONT_BODY
        p.font.size = Pt(13)
        p.font.color.rgb = WHITE
        p.space_after = Pt(8)

    # ====================================================
    # SLIDE 5: Key Technical Innovations (4 Cards)
    # ====================================================
    slide5 = prs.slides.add_slide(blank_layout)
    set_slide_background(slide5, SLATE_BG)
    add_header(slide5, "Key System Innovations & Features", "TECHNICAL CAPABILITIES")

    features = [
        ("📁 Universal Document Parser", BLUE, [
            "Parses PDF, DOCX, PPTX, Images, TXT.",
            "Fast header-level page extraction.",
            "Detects orientation & paper sizes."
        ]),
        ("🎯 Granular Print Options", PURPLE, [
            "B&W vs. Color toggle.",
            "Simplex vs. Duplex (2-sided).",
            "Page ranges (1-3, 5) & multiple copies."
        ]),
        ("⚡ Real-Time Price Engine", EMERALD, [
            "Instant dynamic cost calculation.",
            "B&W ₹2/pg, Duplex ₹4/sheet, Color ₹10.",
            "Generates itemized digital receipts."
        ]),
        ("🛡️ Zero-Trust Data Security", AMBER, [
            "Zero file storage after printing.",
            "Files held only in ephemeral memory.",
            "25s auto-reset timer & data wipe."
        ])
    ]

    for i, (title, color, bullets) in enumerate(features):
        col = i % 2
        row = i // 2
        left = 0.8 + col * 5.9
        top = 1.6 + row * 2.6

        add_accent_card(slide5, left, top, 5.7, 2.35, WHITE, color)
        tb = slide5.shapes.add_textbox(Inches(left + 0.3), Inches(top + 0.2), Inches(5.2), Inches(1.9))
        tf = tb.text_frame
        tf.word_wrap = True

        p1 = tf.paragraphs[0]
        p1.text = title
        p1.font.name = FONT_HEADER
        p1.font.size = Pt(17)
        p1.font.bold = True
        p1.font.color.rgb = NAVY
        p1.space_after = Pt(8)

        for b in bullets:
            pb = tf.add_paragraph()
            pb.text = "• " + b
            pb.font.name = FONT_BODY
            pb.font.size = Pt(13)
            pb.font.color.rgb = TEXT_MUTED
            pb.space_after = Pt(4)

    # ====================================================
    # SLIDE 6: Cloud Printer Bridge & SaaS (Side-by-Side)
    # ====================================================
    slide6 = prs.slides.add_slide(blank_layout)
    set_slide_background(slide6, SLATE_BG)
    add_header(slide6, "Hardware Bridge & Fleet Management", "CLOUD & HARDWARE")

    # Card 1: Cloud Printer Bridge
    add_card(slide6, 0.8, 1.6, 5.7, 5.3, WHITE, BORDER_LIGHT)
    tb1 = slide6.shapes.add_textbox(Inches(1.0), Inches(1.8), Inches(5.3), Inches(4.9))
    tf1 = tb1.text_frame
    tf1.word_wrap = True

    p = tf1.paragraphs[0]
    p.text = "🌉 Cloud Printer Bridge"
    p.font.name = FONT_HEADER
    p.font.size = Pt(19)
    p.font.bold = True
    p.font.color.rgb = BLUE
    p.space_after = Pt(12)

    bridge_bullets = [
        "Connects cloud servers to local physical printers.",
        "Background worker polls cloud job queue every 1.5s.",
        "Spools payloads directly to Windows / Linux drivers.",
        "Works with Brother, HP, Canon, Epson hardware.",
        "Operates offline on local Wi-Fi during internet drops."
    ]
    for b in bridge_bullets:
        pb = tf1.add_paragraph()
        pb.text = "• " + b
        pb.font.name = FONT_BODY
        pb.font.size = Pt(13)
        pb.font.color.rgb = TEXT_DARK
        pb.space_after = Pt(8)

    # Card 2: SaaS Console
    add_card(slide6, 6.8, 1.6, 5.7, 5.3, WHITE, BORDER_LIGHT)
    tb2 = slide6.shapes.add_textbox(Inches(7.0), Inches(1.8), Inches(5.3), Inches(4.9))
    tf2 = tb2.text_frame
    tf2.word_wrap = True

    p = tf2.paragraphs[0]
    p.text = "📊 Central SaaS Console"
    p.font.name = FONT_HEADER
    p.font.size = Pt(19)
    p.font.bold = True
    p.font.color.rgb = EMERALD
    p.space_after = Pt(12)

    saas_bullets = [
        "Live machine status tracking (Online, Offline, Printing).",
        "Real-time paper tray & toner level percentage alerts.",
        "Remote price matrix configuration per machine location.",
        "Comprehensive transaction logs & revenue analytics.",
        "Role-based access for operators & store owners."
    ]
    for b in saas_bullets:
        pb = tf2.add_paragraph()
        pb.text = "• " + b
        pb.font.name = FONT_BODY
        pb.font.size = Pt(13)
        pb.font.color.rgb = TEXT_DARK
        pb.space_after = Pt(8)

    # ====================================================
    # SLIDE 7: Business Model & Feasibility
    # ====================================================
    slide7 = prs.slides.add_slide(blank_layout)
    set_slide_background(slide7, SLATE_BG)
    add_header(slide7, "Unit Economics & Market Opportunity", "BUSINESS MODEL")

    # 3 Stat Cards Top
    stats = [
        ("₹15K - ₹25K", "Low CAPEX / Kiosk", "Printer + Pi/Mini PC + Touch Stand"),
        ("40% - 60%", "Gross Profit Margin", "High margins per printed page"),
        ("3 - 5 Months", "Payback Period", "Fast return on unit investment")
    ]

    for i, (val, title, desc) in enumerate(stats):
        left = 0.8 + i * 3.95
        top = 1.6
        add_card(slide7, left, top, 3.75, 1.8, WHITE, BLUE)

        tb = slide7.shapes.add_textbox(Inches(left + 0.15), Inches(top + 0.15), Inches(3.45), Inches(1.5))
        tf = tb.text_frame
        tf.word_wrap = True

        p1 = tf.paragraphs[0]
        p1.text = val
        p1.font.name = FONT_HEADER
        p1.font.size = Pt(24)
        p1.font.bold = True
        p1.font.color.rgb = BLUE if i==0 else (EMERALD if i==1 else PURPLE)

        p2 = tf.add_paragraph()
        p2.text = title
        p2.font.name = FONT_HEADER
        p2.font.size = Pt(13)
        p2.font.bold = True
        p2.font.color.rgb = NAVY

        p3 = tf.add_paragraph()
        p3.text = desc
        p3.font.name = FONT_BODY
        p3.font.size = Pt(11)
        p3.font.color.rgb = TEXT_MUTED

    # Deployment & Revenue Bottom
    add_card(slide7, 0.8, 3.65, 5.7, 3.25, CARD_BLUE_BG, BLUE)
    tb1 = slide7.shapes.add_textbox(Inches(1.0), Inches(3.85), Inches(5.3), Inches(2.9))
    tf1 = tb1.text_frame
    tf1.word_wrap = True

    p = tf1.paragraphs[0]
    p.text = "📍 Deployment Locations"
    p.font.name = FONT_HEADER
    p.font.size = Pt(17)
    p.font.bold = True
    p.font.color.rgb = BLUE
    p.space_after = Pt(10)

    locs = [
        "• College Campuses & University Libraries.",
        "• Student Hostels & Coaching Hubs.",
        "• Metro Stations & Transit Terminals.",
        "• District Courts & Municipal Offices."
    ]
    for l in locs:
        pb = tf1.add_paragraph()
        pb.text = l
        pb.font.name = FONT_BODY
        pb.font.size = Pt(12.5)
        pb.font.color.rgb = NAVY
        pb.space_after = Pt(6)

    add_card(slide7, 6.8, 3.65, 5.7, 3.25, CARD_GREEN_BG, EMERALD)
    tb2 = slide7.shapes.add_textbox(Inches(7.0), Inches(3.85), Inches(5.3), Inches(2.9))
    tf2 = tb2.text_frame
    tf2.word_wrap = True

    p = tf2.paragraphs[0]
    p.text = "🏢 Revenue Streams"
    p.font.name = FONT_HEADER
    p.font.size = Pt(17)
    p.font.bold = True
    p.font.color.rgb = EMERALD
    p.space_after = Pt(10)

    revs = [
        "• Kiosk Sales: Hardware sales to institutions.",
        "• SaaS Fee: ₹999/month per kiosk cloud telemetry.",
        "• Per-Print Commission: Rev-share per printed page.",
        "• Kiosk Ads: Ad space on 24-inch screen during idle."
    ]
    for r in revs:
        pb = tf2.add_paragraph()
        pb.text = r
        pb.font.name = FONT_BODY
        pb.font.size = Pt(12.5)
        pb.font.color.rgb = NAVY
        pb.space_after = Pt(6)

    # ====================================================
    # SLIDE 8: Social Impact & Roadmap
    # ====================================================
    slide8 = prs.slides.add_slide(blank_layout)
    set_slide_background(slide8, SLATE_BG)
    add_header(slide8, "Social Impact & Expansion Roadmap", "IMPACT & ROADMAP")

    # Impact Left
    add_card(slide8, 0.8, 1.6, 5.7, 5.3, WHITE, BORDER_LIGHT)
    tb1 = slide8.shapes.add_textbox(Inches(1.0), Inches(1.8), Inches(5.3), Inches(4.9))
    tf1 = tb1.text_frame
    tf1.word_wrap = True

    p = tf1.paragraphs[0]
    p.text = "🌱 Social Impact"
    p.font.name = FONT_HEADER
    p.font.size = Pt(19)
    p.font.bold = True
    p.font.color.rgb = EMERALD
    p.space_after = Pt(12)

    impacts = [
        "24/7 printing access for students & researchers.",
        "40% paper savings via default Duplex printing.",
        "100% cashless UPI digital financial inclusion.",
        "Zero malware transmission via infected USBs."
    ]
    for imp in impacts:
        pb = tf1.add_paragraph()
        pb.text = "• " + imp
        pb.font.name = FONT_BODY
        pb.font.size = Pt(13)
        pb.font.color.rgb = TEXT_DARK
        pb.space_after = Pt(10)

    # Roadmap Right
    add_card(slide8, 6.8, 1.6, 5.7, 5.3, WHITE, BORDER_LIGHT)
    tb2 = slide8.shapes.add_textbox(Inches(7.0), Inches(1.8), Inches(5.3), Inches(4.9))
    tf2 = tb2.text_frame
    tf2.word_wrap = True

    p = tf2.paragraphs[0]
    p.text = "🚀 Future Roadmap"
    p.font.name = FONT_HEADER
    p.font.size = Pt(19)
    p.font.bold = True
    p.font.color.rgb = BLUE
    p.space_after = Pt(12)

    roadmaps = [
        "Phase 1 (Current): Core Mobile QR + UPI + Printer Bridge.",
        "Phase 2 (IoT Sensors): Paper & toner level hardware sensors.",
        "Phase 3 (AI & Voice): AI margin optimizer & regional voice UI.",
        "Phase 4 (Photocopy): 2-sided ID card scanner module."
    ]
    for rm in roadmaps:
        pb = tf2.add_paragraph()
        pb.text = "• " + rm
        pb.font.name = FONT_BODY
        pb.font.size = Pt(13)
        pb.font.color.rgb = TEXT_DARK
        pb.space_after = Pt(10)

    # Save Presentation
    output_path = "PrintATM_SIH_Presentation.pptx"
    prs.save(output_path)
    print(f"Minimalist high-impact presentation successfully created at {os.path.abspath(output_path)}")

if __name__ == "__main__":
    create_minimalist_presentation()
