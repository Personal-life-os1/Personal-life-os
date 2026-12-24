/** Lines for the opening screen, one a day. The Arabic is quoted exactly (checked against published texts) and is never translated or split; only the meaning beneath it follows the language. */
export type Verse = { ar: string; ps: string; en: string; source: [ps: string, ar: string, en: string] }

export const VERSES: Verse[] = [
  {
    ar: '«احْرِصْ عَلَى مَا يَنْفَعُكَ، وَاسْتَعِنْ بِاللَّهِ، وَلَا تَعْجِزْ»',
    ps: 'د هغه څه هڅه کوه چې ګټه درته رسوي، له الله څخه مرسته غواړه، او مه بې‌وسه کېږه.',
    en: 'Strive for what benefits you, seek help from Allah, and do not give up.',
    source: ['حدیث شریف، صحیح مسلم 2664', 'حديث شريف، صحيح مسلم 2664', 'Hadith, Sahih Muslim 2664'],
  },
  {
    ar: '﴿إِذَا تَدَايَنتُم بِدَيْنٍ إِلَىٰ أَجَلٍ مُّسَمًّى فَاكْتُبُوهُ﴾',
    ps: 'کله چې تر ټاکلې نېټې یو بل ته قرض ورکوئ، نو ویې لیکئ.',
    en: 'When you contract a debt for a fixed term, write it down.',
    source: ['سورة البقرة، له 282 آیت څخه', 'سورة البقرة، من الآية 282', 'Quran, from Al-Baqarah 2:282'],
  },
  {
    ar: '﴿وَالَّذِينَ إِذَا أَنفَقُوا لَمْ يُسْرِفُوا وَلَمْ يَقْتُرُوا وَكَانَ بَيْنَ ذَٰلِكَ قَوَامًا﴾',
    ps: 'هغه کسان چې کله لګښت کوي، نه اسراف کوي او نه بخل، بلکې د دې دواړو ترمنځ منځلاري وي.',
    en: 'Those who, when they spend, are neither wasteful nor miserly, but keep a balance between the two.',
    source: ['سورة الفرقان، 67 آیت', 'سورة الفرقان، الآية 67', 'Quran, Al-Furqan 25:67'],
  },
  {
    ar: '«أَحَبُّ الأَعْمَالِ إِلَى اللَّهِ أَدْوَمُهَا وَإِنْ قَلَّ»',
    ps: 'الله ته تر ټولو خوښ عمل هغه دی چې دوامداره وي، که څه هم لږ وي.',
    en: 'The deeds most loved by Allah are the most constant, even if they are few.',
    source: ['حدیث شریف، صحیح مسلم 783', 'حديث شريف، صحيح مسلم 783', 'Hadith, Sahih Muslim 783'],
  },
  {
    ar: '«كُلُّكُمْ رَاعٍ، وَكُلُّكُمْ مَسْؤُولٌ عَنْ رَعِيَّتِهِ»',
    ps: 'تاسو ټول ساتونکي یاست، او هر یو د خپل تر لاس لاندې په اړه مسؤول دی.',
    en: 'Each of you is a guardian, and each is answerable for those in his care.',
    source: ['حدیث شریف، صحیح بخاري 893', 'حديث شريف، صحيح البخاري 893', 'Hadith, Sahih al-Bukhari 893'],
  },
  {
    ar: '«نِعْمَ الْمَالُ الصَّالِحُ لِلْمَرْءِ الصَّالِحِ»',
    ps: 'ښه مال د ښه انسان لپاره څومره ښه دی.',
    en: 'How excellent is good wealth for a good person.',
    source: ['حدیث شریف، الأدب المفرد 299', 'حديث شريف، الأدب المفرد 299', 'Hadith, Al-Adab al-Mufrad 299'],
  },
]

/** The same line all day, the next one tomorrow. */
export const verseFor = (d = new Date()) => VERSES[Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5) % VERSES.length]
