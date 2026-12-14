// Suivi en marque blanche : retire de la page tout ce qui identifie la societe (blocs <!--marque--> et /*marque*/).
const stripBrand = (html) => html
  .replace(/<!--marque-->[\s\S]*?<!--\/marque-->/g, '')
  .replace(/\/\*marque\*\/[\s\S]*?\/\*\/marque\*\//g, 'const BRAND = null;');
module.exports = { stripBrand };
