/* Pseudos du jeu : mêmes règles dans le jeu et sur le serveur. Le bloc entre les deux repères est recopié tel quel dans index.html.
   Les listes de mots interdits sont codées, pour ne pas les étaler sous les yeux d'un enfant qui ouvrirait ce fichier */
/* debut commun */
const NOMI=atob('cHV0YWluLHNhbG9wZSxzYWxhdWQsZW5jdWxlLGVuY3VsZXIsY29uYXJkLGNvbmFzc2UsbWVyZGUsYmF0YXJkLGZ1Y2ssYml0Y2gsc2hpdCxwZW5pcyx2YWdpbixib3JkZWwsY2hpb3RlLHBlZG9waGlsLHBlZG9maWwsaGl0bGVyLG5hemksYm91Z25vdWwseW91cGluLHRhcGV0dGUsZ291aW5lLHRhcmxvdXoscG9ybixzZXhlLHN1aWNpZCx2aW9sZXVyLHRlcnJvcmlzLGRhZXNoLGppaGFkLGRqaWhhZCxjb2NhaW5lLGNhbmFiaXMsYnJhbmxldSxicmFubGVyLHN1Y2Vtb2ksc3VjZWJpdCxncm9zZWJpdGUsbWFiaXRlLHRhYml0ZSx3aG9yZSxzbHV0LGN1bnQsYXNob2xlLGJhc3RhcmQsbW90aGVyZixyYXBpc3QsbmlxdWV0LG5pcXVlcixuaWt0YSxuaWt0YW0sZmlsc2RlcHV0ZSxncm9zZXB1dGUsc2FsZXB1dGUsdGFtZXJlLHRhbWV1cixuaWdnZXIsbmlnYSxiYW1ib3VsYSxiaWNvdCxnZXN0YXBvLGF1c2Nod2l0eixob2xvY2F1c3QsYWRtaW4sbW9kZXJhdGV1cixtZWdhZmlnaHQsb2ZmaWNpZWw=').split(','),NOMM=atob('cHV0ZSxwdXRlcyxjb24sY29ucyxjb25lLGN1bCxjdWxzLGJpdGUsYml0ZXMsYml0dGUsY291aWxsZSxjb3VpbGxlcyxjb3VpbGUsY291aWxlcyx2aW9sLHZpb2xlLHBkLHBlZGUscGVkZXMsdGcsZnRnLGZkcCxudG0sbnNtLHBlZG8seml6aSx0ZXViLG5pcXVlLG5payxuaWtlcixuaXEsbmVncm8sbmVncmUsbmVncmVzLGFudXMsZGljayxjb2NrLGZ1ayxmY2ssd3RmLHN0ZnUsZ2F5LGdheXMsbGVzYm8sa2trLGhoLHNleCxzZXh5LG51ZGUsbnVkZXMsbmljaG9uLG5pY2hvbnMsY2hpZW5hc3NlLGVuY3VsZWUscG91Zixwb3VmaWFzc2UscG91Zmlhc2Usc2Fsb3AsY29ubmFyZCxjb25uZSxjb25uZXMsbWVyZGV1eCxkcm9ndWUsc3RyaXBlLHN1cHBvcnQ=').split(',');
const nomSans=t=>t.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/œ/g,'oe').replace(/æ/g,'ae');
/* deux pseudos qui ne diffèrent que par les majuscules, les accents ou les espaces sont le même */
const nomCle=t=>nomSans(t).replace(/[^a-z0-9]/g,'');
const nomPropre=t=>String(t??'').normalize('NFC').replace(/[’`´]/g,"'").replace(/\s+/g,' ').trim();
const nomForme=t=>typeof t=='string'&&t.length>=3&&t.length<=18&&/^[A-Za-zÀ-ÖØ-öø-ÿŒœ][A-Za-zÀ-ÖØ-öø-ÿŒœ0-9]*(?:[ '-][A-Za-zÀ-ÖØ-öø-ÿŒœ0-9]+)*$/.test(t)&&(t.match(/[0-9]/g)||[]).length<=4;
/* gros mots, y compris avec des chiffres à la place des lettres, des lettres doublées ou des espaces */
function nomSale(t){const lu=x=>x.replace(/[0134578]/g,c=>({0:'o',1:'i',3:'e',4:'a',5:'s',7:'t',8:'b'})[c]),un=x=>x.replace(/(.)\1+/g,'$1'),b=nomSans(t),M=b.split(/[^a-z0-9]+/).filter(Boolean),V=[];for(const m of[...M,M.every(x=>x.length<3)?M.join(''):''])V.push(m,lu(m),m.replace(/[0-9]+/g,''));const C=[b,lu(b)].map(x=>x.replace(/[^a-z]/g,''));
 return V.some(m=>m&&(NOMM.includes(m)||NOMM.includes(un(m))))||C.some(c=>NOMI.some(i=>c.includes(i)||un(c).includes(un(i))))}
const nomOk=t=>nomForme(t)&&!nomSale(t);
/* fin commun */
export { nomCle, nomPropre, nomForme, nomSale, nomOk };
