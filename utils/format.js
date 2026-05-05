function formatMoney(value, decimals = 2) {
  return Number(value || 0).toFixed(decimals);
}

function formatError(error) {
  if (!error) return "Error desconocido";

  return (
    error.message ||
    error.body?.msg ||
    error.response?.data?.msg ||
    JSON.stringify(error)
  );
}

module.exports = {
  formatMoney,
  formatError
};
