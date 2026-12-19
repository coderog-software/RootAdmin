// Package provider maps RootAdmin projects, env vars, add-ons and domains to
// Terraform resources.
package provider

import (
	"context"
	"os"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/provider"
	"github.com/hashicorp/terraform-plugin-framework/provider/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/coderog-software/rootadmin/terraform-provider/internal/client"
)

type rootadminProvider struct{ version string }

// New returns the provider factory.
func New(version string) func() provider.Provider {
	return func() provider.Provider { return &rootadminProvider{version: version} }
}

type providerModel struct {
	URL   types.String `tfsdk:"url"`
	Token types.String `tfsdk:"token"`
}

func (p *rootadminProvider) Metadata(_ context.Context, _ provider.MetadataRequest, resp *provider.MetadataResponse) {
	resp.TypeName = "rootadmin"
	resp.Version = p.version
}

func (p *rootadminProvider) Schema(_ context.Context, _ provider.SchemaRequest, resp *provider.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manage RootAdmin projects, environment variables, add-ons and domains. " +
			"Every change runs as a RootAdmin operation, so roles, AI-agent policies, approvals and the audit trail apply.",
		Attributes: map[string]schema.Attribute{
			"url": schema.StringAttribute{
				Optional:    true,
				Description: "Panel address, e.g. https://panel.example.com. Defaults to ROOTADMIN_URL. Must be https unless it is localhost.",
			},
			"token": schema.StringAttribute{
				Optional:    true,
				Sensitive:   true,
				Description: "API token (Settings > API tokens). Defaults to ROOTADMIN_TOKEN. Give it only the scopes your configuration needs.",
			},
		},
	}
}

func (p *rootadminProvider) Configure(ctx context.Context, req provider.ConfigureRequest, resp *provider.ConfigureResponse) {
	var cfg providerModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() {
		return
	}
	url := os.Getenv("ROOTADMIN_URL")
	if !cfg.URL.IsNull() && !cfg.URL.IsUnknown() {
		url = cfg.URL.ValueString()
	}
	token := os.Getenv("ROOTADMIN_TOKEN")
	if !cfg.Token.IsNull() && !cfg.Token.IsUnknown() {
		token = cfg.Token.ValueString()
	}
	if url == "" {
		resp.Diagnostics.AddAttributeError(path.Root("url"), "Missing panel URL", "Set url or ROOTADMIN_URL.")
	}
	if token == "" {
		resp.Diagnostics.AddAttributeError(path.Root("token"), "Missing API token", "Set token or ROOTADMIN_TOKEN.")
	}
	if resp.Diagnostics.HasError() {
		return
	}
	c, err := client.New(url, token)
	if err != nil {
		resp.Diagnostics.AddError("Invalid provider settings", err.Error())
		return
	}
	resp.ResourceData = c
	resp.DataSourceData = c
}

func (p *rootadminProvider) Resources(context.Context) []func() resource.Resource {
	return []func() resource.Resource{
		newProjectResource,
		newEnvVarResource,
		newAddonResource,
		newAddonLinkResource,
		newDomainResource,
	}
}

func (p *rootadminProvider) DataSources(context.Context) []func() datasource.DataSource {
	return []func() datasource.DataSource{newServerDataSource}
}

// clientFrom pulls the configured client out of provider data.
func clientFrom(data any, diags *diag.Diagnostics) *client.Client {
	if data == nil {
		return nil // not configured yet (validation)
	}
	c, ok := data.(*client.Client)
	if !ok {
		diags.AddError("Unexpected provider data", "This is a bug in the RootAdmin provider.")
		return nil
	}
	return c
}

func strPtr(v types.String) any {
	if v.IsNull() || v.IsUnknown() {
		return nil
	}
	return v.ValueString()
}

func optString(p *string) types.String {
	if p == nil {
		return types.StringNull()
	}
	return types.StringValue(*p)
}

func optInt(p *int64) types.Int64 {
	if p == nil {
		return types.Int64Null()
	}
	return types.Int64Value(*p)
}

func optFloat(p *float64) types.Float64 {
	if p == nil {
		return types.Float64Null()
	}
	return types.Float64Value(*p)
}

// keepIfSame keeps what the configuration says when the panel only stored a
// normalised spelling of it (case, surrounding spaces, a trailing slash or
// dot), so a refresh does not show a change nobody made.
func keepIfSame(have types.String, got *string) types.String {
	if got == nil {
		return types.StringNull()
	}
	norm := func(s string) string { return strings.ToLower(strings.TrimRight(strings.TrimSpace(s), "/.")) }
	if !have.IsNull() && !have.IsUnknown() && norm(have.ValueString()) == norm(*got) {
		return have
	}
	return types.StringValue(*got)
}
