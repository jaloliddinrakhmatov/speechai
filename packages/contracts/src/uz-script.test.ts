import { describe, expect, it } from "vitest";
import { toUzScript, uzLatinToCyrillic as t } from "./uz-script";

describe("uzLatinToCyrillic", () => {
  it("maps the basic alphabet", () => {
    expect(t("Toshkent")).toBe("Тошкент");
    expect(t("rahmat")).toBe("раҳмат");
    expect(t("qishloq xo'jaligi")).toBe("қишлоқ хўжалиги");
    expect(t("Assalomu alaykum")).toBe("Ассалому алайкум");
    expect(t("vaqt")).toBe("вақт");
    expect(t("jo'ja")).toBe("жўжа");
    expect(t("zarur")).toBe("зарур");
  });

  it("handles sh / ch digraphs and keeps ng as нг", () => {
    expect(t("shahar")).toBe("шаҳар");
    expect(t("choy")).toBe("чой");
    expect(t("ming")).toBe("минг");
    expect(t("tong")).toBe("тонг");
    expect(t("Is'hoq")).toBe("Исҳоқ");
  });

  it("handles o‘ and g‘ in every apostrophe form", () => {
    for (const mark of ["\u2018", "\u02BB", "'", "`", "\u2019"]) {
      expect(t(`O${mark}zbekiston`)).toBe("Ўзбекистон");
      expect(t(`g${mark}isht`)).toBe("ғишт");
      expect(t(`tog${mark}`)).toBe("тоғ");
    }
    expect(t("qo‘ng‘iroq")).toBe("қўнғироқ");
    expect(t("G‘ulom")).toBe("Ғулом");
  });

  it("handles yo / yu / ya / ye and the yo‘ exception", () => {
    expect(t("yoz")).toBe("ёз");
    expect(t("yog‘")).toBe("ёғ");
    expect(t("yulduz")).toBe("юлдуз");
    expect(t("yaxshi")).toBe("яхши");
    expect(t("yetti")).toBe("етти");
    expect(t("Yer")).toBe("Ер");
    expect(t("yo‘l")).toBe("йўл");
    expect(t("Yo‘q")).toBe("Йўқ");
    expect(t("dunyo")).toBe("дунё");
  });

  it("uses э word-initially and after a vowel, е elsewhere", () => {
    expect(t("ertaga")).toBe("эртага");
    expect(t("Eshik")).toBe("Эшик");
    expect(t("kecha")).toBe("кеча");
    expect(t("poeziya")).toBe("поэзия");
    expect(t("aeroport")).toBe("аэропорт");
    expect(t("(ertaga)")).toBe("(эртага)");
  });

  it("only turns ts into ц for loanwords", () => {
    expect(t("tsement")).toBe("цемент");
    expect(t("litsey")).toBe("лицей");
    expect(t("kontsert")).toBe("концерт");
    expect(t("stantsiya")).toBe("станция");
    expect(t("ketsa")).toBe("кетса");
    expect(t("ketsin")).toBe("кетсин");
    expect(t("aytsam")).toBe("айтсам");
  });

  it("turns the tutuq belgisi between letters into ъ but leaves quotes alone", () => {
    expect(t("ma’lumot")).toBe("маълумот");
    expect(t("maʼno")).toBe("маъно");
    expect(t("ta'sir")).toBe("таъсир");
    expect(t("she'r")).toBe("шеър");
    expect(t("'salom'")).toBe("'салом'");
  });

  it("preserves case, including ALL-CAPS digraphs", () => {
    expect(t("SHAHAR")).toBe("ШАҲАР");
    expect(t("CHOY")).toBe("ЧОЙ");
    expect(t("O‘ZBEKISTON")).toBe("ЎЗБЕКИСТОН");
    expect(t("YAXSHI")).toBe("ЯХШИ");
    expect(t("Shoh")).toBe("Шоҳ");
    expect(t("ERTAGA")).toBe("ЭРТАГА");
  });

  it("passes non-Latin text, digits, punctuation and URLs through", () => {
    expect(t("Привет, мир!")).toBe("Привет, мир!");
    expect(t("Soat 10:00 da")).toBe("Соат 10:00 да");
    expect(t("Sayt: https://example.uz/yozilish")).toBe("Сайт: https://example.uz/yozilish");
    expect(t("Email: info@salon.uz ga yozing")).toBe("Эмаил: info@salon.uz га ёзинг");
    expect(t("")).toBe("");
    expect(t("  \n ")).toBe("  \n ");
  });

  it("converts a full sentence", () => {
    expect(t("Ertaga soat 15:00 ga yozilmoqchiman, bo‘sh vaqt bormi?")).toBe(
      "Эртага соат 15:00 га ёзилмоқчиман, бўш вақт борми?",
    );
  });
});

describe("toUzScript", () => {
  it("only converts Uzbek content when Cyrillic is requested", () => {
    expect(toUzScript("yaxshi", "UZ", "cyrillic")).toBe("яхши");
    expect(toUzScript("yaxshi", "UZ", "latin")).toBe("yaxshi");
    expect(toUzScript("Hello there", "EN", "cyrillic")).toBe("Hello there");
    expect(toUzScript("Привет", "RU", "cyrillic")).toBe("Привет");
    expect(toUzScript("yaxshi", null, "cyrillic")).toBe("yaxshi");
  });
});
