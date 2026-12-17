"""Write the P0 catalog and assemble moodboards from attributed inputs and captures."""

import argparse
import json
import textwrap
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

SOURCE = Path(__file__).parent
ROOT = SOURCE.parent
REPO_VERSION = "185d4bb51b182a421743a144563158d50ef4c696"
ANTHROPIC_VERSION = "c82f95bc9d46711013adb11f692bcd915f559ce0"
ANTHROPIC = f"https://github.com/anthropics/skills/tree/{ANTHROPIC_VERSION}/skills"
CRITERIA = ("style", "retro", "readability", "semantics", "interaction", "mobile", "feasibility", "performance")
SKILLS = [
    dict(id="p0-research", title="Атрибуция визуальных референсов",
         url="https://www.metmuseum.org/policies/image-resources", version="P0 / 1",
         description="Сопоставить каталог источника, права и характер формы. Перенести принцип в самостоятельный эскиз.",
         license="Public Domain для материалов досок", install="Локальный протокол P0, установка не требуется.",
         dependencies="Браузер и сетевой доступ к первоисточникам на этапе исследования.",
         limitations="Право проверяется для каждого объекта. Ключей и стороннего кода нет."),
    dict(id="p0-frontend", title="Anthropic frontend-design",
         url=f"{ANTHROPIC}/frontend-design", version=ANTHROPIC_VERSION,
         description="Связать типографику, композицию HUD и форму интерактивного объекта с художественной задачей.",
         license="Apache-2.0", install="Открыть SKILL.md по зафиксированной ссылке. В P0 применены рекомендации вручную.",
         dependencies="HTML/CSS, стандартные системные шрифты. API и ключей нет.",
         limitations="Текстовый навык для браузерного интерфейса. В каталоге нет исполнительных скриптов."),
    dict(id="p0-art", title="Anthropic algorithmic-art",
         url=f"{ANTHROPIC}/algorithmic-art", version=ANTHROPIC_VERSION,
         description="Описать визуальный алгоритм и сохранить seed, конфигурацию и управляемый просмотр.",
         license="Apache-2.0", install="Открыть SKILL.md и шаблоны зафиксированной версии. Установка в репозиторий не требуется.",
         dependencies="В P0 применён Canvas 2D. Оригинальный рецепт предполагает p5.js.",
         limitations="Адаптированы принципы seed и параметров. Внешний p5.js и шаблонные скрипты не исполнялись. Ключей нет."),
    dict(id="p0-retro", title="Workbench retro game",
         url=".agents/skills/workbench-retro-game/SKILL.md", version=REPO_VERSION,
         description="Ортографическая сетка, одна камера для рендера и выбора, стабильные опорные точки, настоящее управление.",
         license="Репозиторий Workbench", install="Локальный навык уже присутствует в проекте.",
         dependencies="Canvas 2D и Pointer Events. API и ключей нет.",
         limitations="P0 использует игровой подход навыка. Существующая графика и маршруты «Черти» не импортированы."),
    dict(id="p0-browser", title="Anthropic webapp-testing",
         url=f"{ANTHROPIC}/webapp-testing", version=ANTHROPIC_VERSION,
         description="Пройти сценарии в Chromium и зафиксировать повторяемые снимки, ошибки и события курсора.",
         license="Apache-2.0", install="Локальные Python Playwright и Chromium уже установлены. Запуск python src/capture.py.",
         dependencies="Python Playwright и Chromium, только для проверок. Ключей нет.",
         limitations="Применён рецепт прямой проверки статических документов. Сторонние helper-скрипты не запускались."),
]

DESIGNS = [
    dict(
        edition="a", title="Ashen Citadel", tagline="Камень, шпили, редкий свет",
        description="Плотный угольный город с узкими дворами и крепостью-собором. Каменный свиток в центре нижнего края.",
        source="Готический пинакль с шестигранным сечением", credit="Венцель из Оломоуца · The Met · Public Domain",
        url="https://www.metmuseum.org/art/collection/search/336168",
        image="https://images.metmuseum.org/CRDImages/dp/web-large/DP303705.jpg",
        lesson="Разновысотные пинакли и тонкие рёбра собирают силуэт вокруг одной вертикали.",
        tags=["готика", "силуэт", "каменная кладка"],
        steps=["p0-research", "p0-frontend", "p0-retro", "p0-browser"],
        principles=["Башни вырастают от центрального нефа к уровню квартала.",
                    "Тёплый свет занимает площадь окна, а статус подписан у основания здания.",
                    "Свиток сохраняет карту видимой и открывает подробности у нижней кромки."],
        scores=[4, 5, 4, 4, 4, 4, 4, 4],
        score_notes=["Вертикальная иерархия крепости, общий готический язык узнаваем.",
                     "Жёсткая изометрия и ступенчатые теневые грани напоминают ретро-стратегии.",
                     "Шпили хорошо различимы, мелкий каменный фон конкурирует с метками.",
                     "Hermes самый высокий, назначение периферии раскрывает свиток.",
                     "Выбор здания, меню и панорамирование согласованы.",
                     "Раскрытие большим касанием работает, мелким шпилям нужны метки.",
                     "Строительные примитивы и Canvas пригодны для следующей итерации.",
                     "Полотно кэшируется, плотная кладка увеличивает работу при смене seed."],
        palette_names=["Уголь", "Пепельный камень", "Кровля", "Латунь", "Огонь"],
        sample="Часовой в капюшоне · ранг I",
    ),
    dict(
        edition="b", title="Obsidian Dominion", tagline="Плиты, разломы, монолиты",
        description="Открытое вулканическое плато с широким лавовым разломом, террасами и обелисками. Свиток в нижнем левом углу.",
        source="Kīlauea · Lava Channels (Fissure 8)", credit="Hawaiian Volcano Observatory / USGS · Public Domain",
        url="https://www.usgs.gov/media/images/kilauea-volcano-lava-channels-fissure-8",
        image="https://d9-wret.s3.us-west-2.amazonaws.com/assets/palladium/production/s3fs-public/styles/medium/public/thumbnails/image/multimediaFile-2226.jpg?itok=OL90OMYh",
        lesson="Залитая светом расселина разделяет тёмные поля и показывает крупный масштаб территории.",
        tags=["лава", "геометрия", "рельеф"],
        steps=["p0-research", "p0-art", "p0-retro", "p0-browser"],
        principles=["Основной объём Hermes — ступенчатая массивная терраса.",
                    "Резаный вулканический камень выделяет дозор и печи.",
                    "Плашка прижата к углу, чтобы оставить разлом и геометрию в центре."],
        scores=[4, 4, 5, 4, 4, 4, 4, 4],
        score_notes=["Узнаваемая композиция разлома, контуры простых монолитов.",
                     "Ступенчатый рельеф передаёт ретро, HUD более лаконичен.",
                     "Обелиски и широкие поля складываются в читаемый план.",
                     "Размер отличает ядро, форма различает модули.",
                     "Узлы удобно выбирать, пересечения с лавой ждут проверки P1.",
                     "Боковой свиток на телефоне занимает нижнюю кромку.",
                     "Детерминированные высоты есть, правила проходимости — задача P1.",
                     "Просмотр не перерисовывает геометрию при каждом движении камеры."],
        palette_names=["Базальт", "Обсидиан", "Сланец", "Медный пепел", "Лава"],
        sample="Курьер на базальте · ранг I",
    ),
    dict(
        edition="c", title="Manuscript of Hell", tagline="Киноварь, золото, чертёж",
        description="Фолиант с очерченными золотом постройками, чернильными кольцами и сургучным свитком. Печать и подпись узла похожи на книжную миниатюру.",
        source="Belles Heures · Фолио 30r", credit="Братья Лимбурги · The Met · Public Domain",
        url="https://www.metmuseum.org/art/collection/search/470306",
        image="https://images.metmuseum.org/CRDImages/cl/web-large/DP313153.jpg",
        lesson="Цвет рукописной рамки подчиняет мелкие детали центральной миниатюре и подчёркивает иерархию.",
        tags=["фолиант", "миниатюра", "позолота"],
        steps=["p0-research", "p0-frontend", "p0-art", "p0-browser"],
        principles=["На развороте выделены шов, сгибы листов, позолоченные поля и роза ветров.",
                    "Гравированный штрих и растительные росчерки очерчивают границу миниатюры.",
                    "Сургучная печать связывает выбор здания и раскрытый свиток."],
        scores=[5, 4, 3, 4, 4, 4, 3, 4],
        score_notes=["Книжная техника и изометрическая миниатюра дают самостоятельный облик.",
                     "Миниатюра напоминает экран карты, стиль HUD ближе к рукописи.",
                     "Контрастный золотой контур местами повышает плотность изображения.",
                     "Подписи и свиток показывают одни и те же реальные роли.",
                     "Фокус, выбор и кнопка свитка доступны в карте и меню.",
                     "Свиток адаптируется, в узкой карте плотнее золотые линии.",
                     "Потребуется контролировать плотность визуальных украшений.",
                     "Подготовленные текстуры остаются кэшированными в Canvas."],
        palette_names=["Винные чернила", "Пергамент", "Киноварь", "Сусальное золото", "Янтарь"],
        sample="Писец в дорожном плаще · ранг I",
    ),
    dict(
        edition="d", title="Cinder Network", tagline="Медные трассы, реле, сигналы",
        description="Изометрический технический атлас с медными трассами, релейными башнями и прямоугольным инспектором. Видны маршруты демо-событий.",
        source="Электрическая схема телеграфа", credit="Popular Science Monthly, 1876 · Public Domain Mark",
        url="https://commons.wikimedia.org/wiki/File:PSM_V09_D095_Electrical_layout_of_telegraph_equipment.jpg",
        image="https://upload.wikimedia.org/wikipedia/commons/e/ec/PSM_V09_D095_Electrical_layout_of_telegraph_equipment.jpg",
        lesson="Однозначные соединения и клеммы читаются раньше деталей корпуса прибора.",
        tags=["реле", "трассы", "инженерная графика"],
        steps=["p0-research", "p0-retro", "p0-frontend", "p0-art", "p0-browser"],
        principles=["Контур трассы виден и в покое, движущийся агент появляется при воспроизведении события.",
                    "Кольцевые реле отличаются от шкафов архива и арки кузницы.",
                    "Инспектор выделяет текстовый статус и код узла."],
        scores=[5, 3, 5, 5, 4, 4, 4, 5],
        score_notes=["Релейная архитектура делает карту узнаваемым чертежом.",
                     "Схемотехника снижает ощущение типичной готической RPG.",
                     "Проводники и клеммы помогают различать нагрузки и адресатов.",
                     "Направление движения совпадает с направлением тестового обмена.",
                     "Карта и свиток доступны клавишами, касанием и мышью.",
                     "На телефоне карта получает весь экран и нижний свиток.",
                     "Телеметрия в P6 потребует отдельного нормализатора событий.",
                     "Трассы кэшируются, в движении перерисовывается только слой события."],
        palette_names=["Тёмный лак", "Окисленная медь", "Изолятор", "Контакт", "Импульс"],
        sample="Релейный связной · ранг I",
    ),
]


def artifact(edition, key, title, kind, extension, stage, license="", provenance=""):
    return dict(id=f"p0-{edition}-{key}", title=title, type=kind, path=edition + extension,
                license=license or "Оригинальный материал Workbench", step_skill_id=stage, provenance=provenance)


def catalog(configs):
    references = []
    variants = []
    for spec, config in zip(DESIGNS, configs, strict=True):
        edition = spec["edition"]
        refs = f"p0-{edition}-reference"
        references.append(dict(id=refs, title=spec["source"], url=spec["url"], description=spec["lesson"],
                               tags=spec["tags"], credit=spec["credit"], license="Public Domain",
                               artifact_id=refs))
        p = config["map"]
        colors = [p["background"], p["wallDark"], p["top"], p["edge"], p["sun"]]
        map_stage = "p0-art" if "p0-art" in spec["steps"] else "p0-retro"
        component_stage = "p0-frontend" if "p0-frontend" in spec["steps"] else "p0-retro"
        artifacts = [
            artifact(edition, "preview", "Интерактивная карта", "preview", ".html", map_stage),
            artifact(edition, "screenshot", "Карта · Chromium 1200 × 760", "screenshot", ".png", "p0-browser"),
            artifact(edition, "moodboard", "Мудборд и палитра", "moodboard", "-board.png", "p0-research",
                     "Оригинальная композиция с референсом Public Domain", spec["credit"]),
            artifact(edition, "details", "Метод, атрибуция, критерии", "details", "-notes.md", "p0-research"),
            artifact(edition, "component", "Свиток · интерактивный компонент", "component", "-component.html", component_stage),
            artifact(edition, "scroll", "Карта с раскрытым свитком · Chromium", "screenshot", "-scroll.png", "p0-browser"),
            artifact(edition, "reference", spec["source"], "image", "-reference.jpg", "p0-research",
                     "Public Domain", spec["url"]),
        ]
        if "p0-retro" in spec["steps"] and map_stage != "p0-retro" and component_stage != "p0-retro":
            artifacts.append(dict(id=f"p0-{edition}-map-source", title="Исходник проекции и управления", type="source",
                                  path="src/preview.js", filename="preview.js", license="Оригинальный материал Workbench",
                                  step_skill_id="p0-retro"))
        score_notes = dict(zip(CRITERIA, spec["score_notes"], strict=True))
        scores = dict(zip(CRITERIA, spec["scores"], strict=True))
        variants.append(dict(id=f"p0-{edition}", label=edition.upper(), title=spec["title"], seed=120,
                             description=spec["description"], skill_ids=spec["steps"], scores=scores,
                             score_notes=score_notes, reference_ids=[refs], palette=colors,
                             principles=spec["principles"], artifacts=artifacts, cost=0))
        step_ids = {step["id"]: step["title"] for step in SKILLS}
        steps = "\n".join(f"{n}. {step_ids[entry]}" for n, entry in enumerate(spec["steps"], 1))
        principles = "\n".join(f"- {principle}" for principle in spec["principles"])
        criteria = "\n".join(f"- {key} {scores[key]} / 5. {note}" for key, note in score_notes.items())
        swatches = " · ".join(f"{name} `{color}`" for name, color in zip(spec["palette_names"], colors, strict=True))
        notes = f"""# {spec["title"]}

{spec["description"]}

## Референс

{spec["lesson"]} [{spec["source"]}]({spec["url"]}). {spec["credit"]}.

{swatches}.

{principles}

## Последовательность

{steps}

Общий сценарий P0 использует ядро Hermes, сбор Telegram, историю чатов, маршрутизатор локальных моделей и черновики Codex. Состояния, количество LLM и маршруты демонстрационные. Узел строения имеет описанную службу. Ранги относятся к представленным экземплярам LLM.

Данные сравнения зафиксированы при seed 120, Chromium 1200 × 760, плотности 1×. JavaScript и CSS встроены в каждый HTML. Превью меняет seed, камеру, выбранное здание и состояние свитка. У повтора события направление задано сценарием. Сборка не использует API и ключей. Платных внешних вызовов для этих артефактов не было. Ручная длительность отдельных шагов не измерялась.

## Предварительная оценка

{criteria}
"""
        (ROOT / f"{edition}-notes.md").write_text(notes, encoding="utf-8", newline="\n")
    data = {"parameters": {"viewport": "1200x760", "device_scale": 1, "scenario": "workbench-demo-v1",
                           "model": None, "renderer": "canvas2d", "render_version": "p0-1"},
            "skills": SKILLS, "references": references, "variants": variants}
    (ROOT / "manifest.json").write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def board(spec, config, ref_folder, font_folder):
    edition = spec["edition"]
    original = ref_folder / f"infernum-ref-{edition}.jpg"
    photo = ImageOps.exif_transpose(Image.open(original)).convert("RGB")
    photo.thumbnail((920, 920))
    photo.save(ROOT / f"{edition}-reference.jpg", quality=90, optimize=True)
    map_image = Image.open(ROOT / f"{edition}.png").convert("RGB")
    colors = config["map"]
    background = colors["background"]
    accent = colors["edge"]
    body = "#e8d4b8"
    panel = Image.new("RGB", (1200, 760), background)
    draw = ImageDraw.Draw(panel)
    serif = str(font_folder / "georgia.ttf")
    sans = str(font_folder / "segoeui.ttf")

    def label(x, y, value, size, color=body, font=sans):
        draw.text((x, y), value, font=ImageFont.truetype(font, size), fill=color)

    def place(img, rect, crop=False):
        x, y, width, height = rect
        image = ImageOps.fit(img, (width, height)) if crop else ImageOps.contain(img, (width, height))
        panel.paste(image, (x + (width - image.width) // 2, y + (height - image.height) // 2))
        draw.rectangle((x, y, x + width, y + height), outline=accent, width=1)

    draw.rectangle((13, 13, 1186, 746), outline=accent, width=1)
    label(38, 31, "INFERNUM    /    P0   /   " + edition.upper(), 16, accent)
    label(38, 54, spec["title"], 46, body, serif)
    label(40, 113, spec["tagline"], 18, accent)
    place(photo, (38, 158, 370, 327))
    label(38, 494, spec["source"], 18)
    for i, line in enumerate(textwrap.wrap(spec["credit"], 48)):
        label(38, 519 + i * 19, line, 13, accent)
    for i, line in enumerate(textwrap.wrap(spec["lesson"], 41)):
        label(38, 564 + i * 22, line, 16)
    place(map_image.crop((360, 118, 840, 492)), (436, 158, 480, 327), crop=True)
    label(437, 494, "Силуэт ядра и соседних служб", 18)
    # Hermes at (0, 0), marker centered, with the sample agent offset from the world origin.
    person = map_image.crop((625, 406, 670, 452))
    person = person.resize((194, 198), Image.Resampling.NEAREST)
    place(person, (946, 158, 217, 198))
    for i, line in enumerate(textwrap.wrap(spec["sample"].replace("ранг ", "ранг\u00a0"), 23)):
        label(947, 366 + i * 19, line, 15)
    for i, (name, color) in enumerate(zip(spec["palette_names"], ["background", "wallDark", "top", "edge", "sun"], strict=True)):
        x = 436 + i * 146
        draw.rectangle((x, 558, x + 129, 623), fill=colors[color], outline=accent)
        label(x, 632, name, 13)
        label(x, 652, colors[color].upper(), 13, accent)
    label(38, 697, "Изометрия · seed 120 · собственная геометрия и элементы интерфейса", 14, accent)
    panel.save(ROOT / f"{edition}-board.png", optimize=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--references", type=Path, required=True, help="Local folder holding the four attributed JPEG inputs.")
    parser.add_argument("--fonts", type=Path, required=True, help="Folder containing Georgia and Segoe UI fonts.")
    args = parser.parse_args()
    configs = json.loads((SOURCE / "directions.json").read_text(encoding="utf-8"))
    for details, direction in zip(DESIGNS, configs, strict=True):
        board(details, direction, args.references, args.fonts)
    catalog(configs)
