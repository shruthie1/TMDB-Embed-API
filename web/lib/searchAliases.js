/**
 * Nicknames TMDB's also_known_as lacks, reviewed by hand (2026-12-25).
 * TMDB person id -> names people type. Only whole-name matches count, and a
 * hit here outranks a TMDB alias ("megastar" is Chiranjeevi, though TMDB
 * also lists it for Mammootty). Telugu first, then Tamil, Hindi, others.
 */
export const ALIASES = {
  148037: ['jr ntr', 'ntr', 'ntr jr', 'tarak', 'young tiger', 'ఎన్టీఆర్', 'जूनियर एनटीआर'], // N.T. Rama Rao Jr.
  237045: ['rebel star', 'prabhas raju', 'ప్రభాస్', 'प्रभास'], // Prabhas
  116924: ['ssmb', 'superstar mahesh', 'prince mahesh', 'మహేష్ బాబు', 'महेश बाबू'], // Mahesh Babu
  147079: ['megastar', 'mega star', 'chiru', 'चिरंजीवी'], // Chiranjeevi
  237048: ['power star', 'powerstar', 'pspk', 'పవన్ కళ్యాణ్', 'पवन कल्याण'], // Pawan Kalyan
  147023: ['charan', 'cherry', 'mega power star', 'global star', 'రామ్ చరణ్', 'राम चरण'], // Ram Charan
  108215: ['bunny', 'stylish star', 'icon star', 'అల్లు అర్జున్', 'अल्लू अर्जुन'], // Allu Arjun
  150529: ['balayya', 'nbk', 'balakrishna'], // Nandamuri Balakrishna
  225387: ['natural star'], // Nani
  146935: ['mass maharaja'], // Ravi Teja
  1508809: ['rowdy star'], // Vijay Deverakonda
  91555: ['rajini', 'rajni', 'thalaivar', 'superstar rajini', 'రజినీకాంత్', 'रजनीकांत'], // Rajinikanth
  91547: ['thalapathy', 'thalapathi', 'ilayathalapathy'], // Vijay
  93193: ['ulaganayagan', 'ulaga nayagan', 'కమల్ హాసన్', 'कमल हासन'], // Kamal Haasan
  93191: ['chiyaan', 'chiyan'], // Vikram
  148360: ['thala', 'ajith'], // Ajith Kumar
  85720: ['surya'], // Suriya
  91548: ['lady superstar'], // Nayanthara
  1293681: ['rocking star', 'rocky bhai'], // Yash
  35742: ['srk', 'king khan', 'शाहरुख़ ख़ान', 'शाहरुख खान'], // Shah Rukh Khan
  42802: ['sallu', 'bhaijaan', 'सलमान ख़ान', 'सलमान खान'], // Salman Khan
  35780: ['big b', 'bachchan', 'अमिताभ बच्चन'], // Amitabh Bachchan
};
